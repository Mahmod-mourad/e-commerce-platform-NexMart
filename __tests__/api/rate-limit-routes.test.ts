import { NextRequest } from "next/server"

jest.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: jest.fn(), findFirst: jest.fn(), create: jest.fn() },
    passwordResetToken: { deleteMany: jest.fn(), create: jest.fn() },
    newsletterSubscriber: { upsert: jest.fn() },
    $transaction: jest.fn().mockResolvedValue([]),
  },
}))
jest.mock("@/lib/auth", () => ({
  signToken: jest.fn().mockResolvedValue("t"),
  setAuthCookie: jest.fn(),
}))
jest.mock("@/lib/email", () => ({ sendPasswordResetEmail: jest.fn() }))
jest.mock("bcryptjs", () => ({ hash: jest.fn().mockResolvedValue("h"), compare: jest.fn().mockResolvedValue(false) }))

import bcrypt from "bcryptjs"
import { POST as login } from "@/app/api/auth/login/route"
import { POST as register } from "@/app/api/auth/register/route"
import { POST as forgot } from "@/app/api/auth/forgot-password/route"
import { POST as newsletter } from "@/app/api/newsletter/route"
import { prisma } from "@/lib/prisma"
import { resetDefaultStore } from "@/lib/rate-limit"

let ipCounter = 0
const freshIp = () => `10.0.${Math.floor(++ipCounter / 250)}.${ipCounter % 250}`

const req = (path: string, body: unknown, ip: string) =>
  new NextRequest(`http://localhost${path}`, {
    method: "POST",
    headers: { "x-forwarded-for": ip },
    body: JSON.stringify(body),
  })

beforeAll(() => {
  // Tests default to "off" so unrelated suites never share a bucket; this suite is
  // about the limiter, so it opts in.
  process.env.RATE_LIMIT_STORE = "memory"
  resetDefaultStore()
})

afterAll(() => {
  delete process.env.RATE_LIMIT_STORE
  resetDefaultStore()
})

beforeEach(() => {
  jest.clearAllMocks()
  ;(prisma.user.findUnique as jest.Mock).mockResolvedValue(null)
  ;(prisma.user.findFirst as jest.Mock).mockResolvedValue(null)
  ;(prisma.user.create as jest.Mock).mockResolvedValue({ id: "u", name: "N", email: "a@b.co", role: "user" })
})

async function exhaust(call: (ip: string) => Promise<Response>, allowed: number) {
  const ip = freshIp()
  for (let i = 0; i < allowed; i++) {
    expect((await call(ip)).status).not.toBe(429)
  }
  const blocked = await call(ip)
  return { ip, blocked }
}

describe("rate limiting", () => {
  it("login: blocks the 11th attempt from one IP with 429 and Retry-After", async () => {
    // Different emails each time so only the per-IP budget is in play.
    let n = 0
    const { blocked } = await exhaust((ip) => login(req("/api/auth/login", { email: `u${n++}@x.co`, password: "pw" }, ip)), 10)

    expect(blocked.status).toBe(429)
    expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThan(0)
  })

  it("login: blocks the 6th attempt against one account even from different IPs", async () => {
    for (let i = 0; i < 5; i++) {
      expect((await login(req("/api/auth/login", { email: "victim@x.co", password: "pw" }, freshIp()))).status).toBe(401)
    }

    const response = await login(req("/api/auth/login", { email: "victim@x.co", password: "pw" }, freshIp()))

    expect(response.status).toBe(429)
  })

  it("login: a blocked request never reaches the database", async () => {
    const ip = freshIp()
    for (let i = 0; i < 10; i++) await login(req("/api/auth/login", { email: `w${i}@x.co`, password: "pw" }, ip))
    ;(prisma.user.findFirst as jest.Mock).mockClear()

    const response = await login(req("/api/auth/login", { email: "last@x.co", password: "pw" }, ip))

    expect(response.status).toBe(429)
    expect(prisma.user.findFirst).not.toHaveBeenCalled()
  })

  it("register: blocks the 6th attempt in the window", async () => {
    const { blocked } = await exhaust(
      (ip) => register(req("/api/auth/register", { name: "Nour", email: "a@b.co", password: "password123" }, ip)),
      5,
    )

    expect(blocked.status).toBe(429)
  })

  it("forgot-password: blocks the 6th request in the window", async () => {
    const { blocked } = await exhaust((ip) => forgot(req("/api/auth/forgot-password", { email: "a@b.co" }, ip)), 5)

    expect(blocked.status).toBe(429)
  })

  it("newsletter: blocks the 6th signup in the window", async () => {
    const { blocked } = await exhaust((ip) => newsletter(req("/api/newsletter", { email: "a@b.co" }, ip)), 5)

    expect(blocked.status).toBe(429)
  })

  it("one IP being blocked does not block another", async () => {
    const { blocked } = await exhaust((ip) => forgot(req("/api/auth/forgot-password", { email: "a@b.co" }, ip)), 5)
    expect(blocked.status).toBe(429)

    expect((await forgot(req("/api/auth/forgot-password", { email: "a@b.co" }, freshIp()))).status).toBe(200)
  })
})

describe("account enumeration", () => {
  it("login runs a password comparison even when the email is unknown (no timing shortcut)", async () => {
    await login(req("/api/auth/login", { email: "nobody@x.co", password: "pw" }, freshIp()))

    expect(bcrypt.compare).toHaveBeenCalledTimes(1)
  })

  it("login gives the same status and body for an unknown email and a wrong password", async () => {
    const unknown = await login(req("/api/auth/login", { email: "nobody@x.co", password: "pw" }, freshIp()))
    ;(prisma.user.findFirst as jest.Mock).mockResolvedValue({ id: "u", email: "real@x.co", password: "hash", role: "user" })
    const wrong = await login(req("/api/auth/login", { email: "real@x.co", password: "pw" }, freshIp()))

    expect(unknown.status).toBe(wrong.status)
    expect(await unknown.json()).toEqual(await wrong.json())
  })

  it("register does not say that the email is already registered", async () => {
    ;(prisma.user.findUnique as jest.Mock).mockResolvedValue({ id: "u", email: "a@b.co" })

    const response = await register(req("/api/auth/register", { name: "Nour", email: "a@b.co", password: "password123" }, freshIp()))
    const body = await response.json()

    expect(response.status).toBe(409)
    expect(JSON.stringify(body)).not.toMatch(/already|exists|registered/i)
  })

  it("forgot-password answers identically whether or not the account exists", async () => {
    const missing = await forgot(req("/api/auth/forgot-password", { email: "nobody@x.co" }, freshIp()))
    ;(prisma.user.findFirst as jest.Mock).mockResolvedValue({ id: "u", email: "real@x.co", name: "R" })
    const present = await forgot(req("/api/auth/forgot-password", { email: "real@x.co" }, freshIp()))

    expect(missing.status).toBe(present.status)
    expect(await missing.json()).toEqual(await present.json())
  })
})
