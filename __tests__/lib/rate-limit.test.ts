import { NextRequest } from "next/server"

import {
  MemoryRateLimitStore,
  createRateLimiter,
  clientIp,
  rateLimitResponse,
  type RateLimitStore,
} from "@/lib/rate-limit"

const NOW = 1_700_000_000_000

describe("MemoryRateLimitStore", () => {
  it("counts hits inside a window and resets after it", async () => {
    let now = NOW
    const store = new MemoryRateLimitStore(() => now)

    expect((await store.hit("k", 1000)).count).toBe(1)
    expect((await store.hit("k", 1000)).count).toBe(2)

    now += 1001
    expect((await store.hit("k", 1000)).count).toBe(1)
  })

  it("keeps keys independent", async () => {
    const store = new MemoryRateLimitStore(() => NOW)
    await store.hit("a", 1000)
    await store.hit("a", 1000)

    expect((await store.hit("b", 1000)).count).toBe(1)
  })

  it("does not grow forever: expired keys are swept", async () => {
    let now = NOW
    const store = new MemoryRateLimitStore(() => now, 10)
    for (let i = 0; i < 10; i++) await store.hit(`k${i}`, 1000)
    now += 5000
    await store.hit("fresh", 1000)

    expect(store.size()).toBe(1)
  })
})

describe("createRateLimiter", () => {
  it("allows up to the limit and blocks the next call with a retry time", async () => {
    const store = new MemoryRateLimitStore(() => NOW)
    const limiter = createRateLimiter({ store, scope: "login", limit: 2, windowMs: 60_000 })

    expect((await limiter.check("1.2.3.4")).allowed).toBe(true)
    expect((await limiter.check("1.2.3.4")).allowed).toBe(true)
    const blocked = await limiter.check("1.2.3.4")

    expect(blocked.allowed).toBe(false)
    expect(blocked.retryAfterSeconds).toBe(60)
  })

  it("scopes keys so a login limit does not consume the register limit", async () => {
    const store = new MemoryRateLimitStore(() => NOW)
    const login = createRateLimiter({ store, scope: "login", limit: 1, windowMs: 1000 })
    const register = createRateLimiter({ store, scope: "register", limit: 1, windowMs: 1000 })

    await login.check("ip")

    expect((await register.check("ip")).allowed).toBe(true)
  })

  it("fails open (and says so) when the store is down, rather than locking everyone out", async () => {
    const broken: RateLimitStore = { hit: jest.fn().mockRejectedValue(new Error("db down")) }
    const errors = jest.spyOn(console, "error").mockImplementation(() => {})
    const limiter = createRateLimiter({ store: broken, scope: "x", limit: 1, windowMs: 1000 })

    expect((await limiter.check("ip")).allowed).toBe(true)
    expect(errors).toHaveBeenCalled()
    errors.mockRestore()
  })
})

describe("clientIp", () => {
  const req = (headers: Record<string, string>) => new NextRequest("http://localhost/x", { headers })

  it("uses the first x-forwarded-for entry", () => {
    expect(clientIp(req({ "x-forwarded-for": "9.9.9.9, 10.0.0.1" }))).toBe("9.9.9.9")
  })

  it("falls back to x-real-ip, then to a shared bucket", () => {
    expect(clientIp(req({ "x-real-ip": "8.8.8.8" }))).toBe("8.8.8.8")
    expect(clientIp(req({}))).toBe("unknown")
  })
})

describe("rateLimitResponse", () => {
  it("is a 429 with Retry-After", async () => {
    const response = rateLimitResponse(42)

    expect(response.status).toBe(429)
    expect(response.headers.get("Retry-After")).toBe("42")
    await expect(response.json()).resolves.toEqual({ error: "Too many requests. Please try again later." })
  })
})
