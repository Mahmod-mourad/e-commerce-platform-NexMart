import { NextRequest } from "next/server"
import { createHash } from "crypto"

jest.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: jest.fn(), findFirst: jest.fn(), update: jest.fn() },
    passwordResetToken: { deleteMany: jest.fn(), create: jest.fn() },
    $transaction: jest.fn().mockResolvedValue([]),
  },
}))
jest.mock("@/lib/email", () => ({ sendPasswordResetEmail: jest.fn() }))
jest.mock("@/lib/password-reset", () => ({
  ...jest.requireActual("@/lib/password-reset"),
  consumeResetToken: jest.fn(),
}))
jest.mock("bcryptjs", () => ({ hash: jest.fn().mockResolvedValue("new-bcrypt-hash"), compare: jest.fn() }))

import { POST as forgot } from "@/app/api/auth/forgot-password/route"
import { POST as reset } from "@/app/api/auth/reset-password/route"
import { prisma } from "@/lib/prisma"
import { sendPasswordResetEmail } from "@/lib/email"
import { consumeResetToken } from "@/lib/password-reset"

const post = (path: string, body: unknown) =>
  new NextRequest(`http://localhost${path}`, { method: "POST", body: JSON.stringify(body) })

beforeEach(() => {
  jest.clearAllMocks()
  ;(prisma.user.findUnique as jest.Mock).mockResolvedValue({ id: "u1", email: "a@b.co", name: "Nour" })
  ;(prisma.user.findFirst as jest.Mock).mockResolvedValue({ id: "u1", email: "a@b.co", name: "Nour" })
})

describe("POST /api/auth/forgot-password", () => {
  it("emails the raw token but stores only its hash", async () => {
    await forgot(post("/api/auth/forgot-password", { email: "a@b.co" }))

    const [, , url] = (sendPasswordResetEmail as jest.Mock).mock.calls[0]
    const raw = new URL(url).searchParams.get("token")!
    const { data } = (prisma.passwordResetToken.create as jest.Mock).mock.calls[0][0]

    expect(data.tokenHash).toBe(createHash("sha256").update(raw).digest("hex"))
    expect(data).not.toHaveProperty("token")
    expect(JSON.stringify(data)).not.toContain(raw)
  })

  it("tells the user the link lasts one hour", async () => {
    await forgot(post("/api/auth/forgot-password", { email: "a@b.co" }))

    expect((sendPasswordResetEmail as jest.Mock).mock.calls.length).toBe(1)
  })
})

describe("POST /api/auth/reset-password", () => {
  it("hands the raw token to the single-use consumer and returns 200 on success", async () => {
    ;(consumeResetToken as jest.Mock).mockResolvedValue(true)

    const response = await reset(post("/api/auth/reset-password", { token: "rawtoken", password: "password123" }))

    expect(response.status).toBe(200)
    expect(consumeResetToken).toHaveBeenCalledWith("rawtoken", "new-bcrypt-hash")
  })

  it("returns 400 for an invalid, expired or already used token", async () => {
    ;(consumeResetToken as jest.Mock).mockResolvedValue(false)

    const response = await reset(post("/api/auth/reset-password", { token: "rawtoken", password: "password123" }))

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toEqual({ error: "Invalid or expired token" })
  })
})
