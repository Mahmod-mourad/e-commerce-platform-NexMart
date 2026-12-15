import { NextRequest } from "next/server"
import Redis from "ioredis"

import {
  RedisRateLimitStore,
  PrismaRateLimitStore,
  MemoryRateLimitStore,
  createRateLimiter,
  getDefaultStore,
  rateLimitResponse,
  resetDefaultStore,
  type RateLimitStore,
} from "@/lib/rate-limit"

const REDIS_URL = process.env.REDIS_URL
let reachable = false

beforeAll(async () => {
  if (!REDIS_URL) return
  const probe = new Redis(REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 0, retryStrategy: () => null })
  probe.on("error", () => {})
  try {
    await probe.connect()
    await probe.ping()
    reachable = true
  } catch {
    reachable = false
  } finally {
    probe.disconnect()
  }
  if (!reachable && process.env.REQUIRE_REDIS === "1") throw new Error("REQUIRE_REDIS=1 but Redis is not reachable")
})

/** Skips (passes vacuously) when no Redis is configured; CI sets REQUIRE_REDIS=1. */
const itRedis = (name: string, fn: () => Promise<void>) =>
  it(name, async () => {
    if (reachable) await fn()
  })

const key = () => `test:${Math.random().toString(36).slice(2)}`

describe("RedisRateLimitStore (real Redis)", () => {
  itRedis("counts hits in a window and reports time left", async () => {
    const store = new RedisRateLimitStore(REDIS_URL!)
    const k = key()

    expect((await store.hit(k, 60_000)).count).toBe(1)
    const second = await store.hit(k, 60_000)
    expect(second.count).toBe(2)
    expect(second.resetInMs).toBeGreaterThan(0)
    expect(second.resetInMs).toBeLessThanOrEqual(60_000)
    await store.close()
  })

  itRedis("starts a new window once the old one expires", async () => {
    const store = new RedisRateLimitStore(REDIS_URL!)
    const k = key()
    await store.hit(k, 300)
    await store.hit(k, 300)

    await new Promise((r) => setTimeout(r, 400))

    expect((await store.hit(k, 300)).count).toBe(1)
    await store.close()
  })

  itRedis("is shared across two app instances (separate connections)", async () => {
    const instanceA = new RedisRateLimitStore(REDIS_URL!)
    const instanceB = new RedisRateLimitStore(REDIS_URL!)
    const shared = key()
    const a = createRateLimiter({ scope: shared, limit: 3, windowMs: 60_000, store: instanceA })
    const b = createRateLimiter({ scope: shared, limit: 3, windowMs: 60_000, store: instanceB })

    // Two requests land on instance A, two on instance B: the fourth overall is blocked.
    expect((await a.check("1.2.3.4")).allowed).toBe(true)
    expect((await b.check("1.2.3.4")).allowed).toBe(true)
    expect((await a.check("1.2.3.4")).allowed).toBe(true)
    const blocked = await b.check("1.2.3.4")

    expect(blocked.allowed).toBe(false)
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0)
    await Promise.all([instanceA.close(), instanceB.close()])
  })

  itRedis("loses no counts under concurrent hits from two instances", async () => {
    const a = new RedisRateLimitStore(REDIS_URL!)
    const b = new RedisRateLimitStore(REDIS_URL!)
    const k = key()

    const results = await Promise.all(
      Array.from({ length: 30 }, (_, i) => (i % 2 ? a : b).hit(k, 60_000)),
    )

    expect(results.map((r) => r.count).sort((x, y) => x - y)).toEqual(Array.from({ length: 30 }, (_, i) => i + 1))
    await Promise.all([a.close(), b.close()])
  })

  it("rejects (so the limiter can decide) when Redis is unreachable", async () => {
    const store = new RedisRateLimitStore("redis://127.0.0.1:1", { connectTimeout: 200 })

    await expect(store.hit("k", 1000)).rejects.toThrow()
    await store.close()
  })
})

describe("failure policy", () => {
  const broken: RateLimitStore = { hit: jest.fn().mockRejectedValue(new Error("store down")) }

  beforeEach(() => jest.spyOn(console, "error").mockImplementation(() => {}))
  afterEach(() => jest.restoreAllMocks())

  it("fails closed by default: a store outage blocks instead of waving requests through", async () => {
    const limiter = createRateLimiter({ scope: "login", limit: 5, windowMs: 1000, store: broken })

    expect(await limiter.check("ip")).toMatchObject({ allowed: false, unavailable: true })
  })

  it("can be configured to fail open for low-risk routes", async () => {
    const limiter = createRateLimiter({ scope: "newsletter", limit: 5, windowMs: 1000, store: broken, failMode: "open" })

    expect(await limiter.check("ip")).toMatchObject({ allowed: true })
  })

  it("answers an unavailable limiter with 503, not 429", async () => {
    const response = rateLimitResponse({ allowed: false, retryAfterSeconds: 0, unavailable: true })

    expect(response.status).toBe(503)
    expect(response.headers.get("Retry-After")).toBe("30")
  })
})

describe("store selection", () => {
  const saved = { ...process.env }
  afterEach(() => {
    process.env = { ...saved }
    resetDefaultStore()
  })
  const pick = (env: Record<string, string | undefined>) => {
    process.env = { ...saved, RATE_LIMIT_STORE: undefined, REDIS_URL: undefined, ...env } as NodeJS.ProcessEnv
    resetDefaultStore()
    return getDefaultStore()
  }

  it("uses Redis whenever REDIS_URL is set", () => {
    expect(pick({ NODE_ENV: "production", REDIS_URL: "redis://localhost:6379" })).toBeInstanceOf(RedisRateLimitStore)
  })

  it("falls back to PostgreSQL in production without REDIS_URL", () => {
    expect(pick({ NODE_ENV: "production" })).toBeInstanceOf(PrismaRateLimitStore)
  })

  it("uses memory in development and an explicit RATE_LIMIT_STORE wins", () => {
    expect(pick({ NODE_ENV: "development" })).toBeInstanceOf(MemoryRateLimitStore)
    expect(pick({ NODE_ENV: "production", REDIS_URL: "redis://x", RATE_LIMIT_STORE: "memory" })).toBeInstanceOf(MemoryRateLimitStore)
  })
})

describe("route behaviour when the limiter is unavailable", () => {
  it("login answers 503 when the store is down", async () => {
    jest.resetModules()
    jest.doMock("@/lib/prisma", () => ({ prisma: {} }))
    jest.doMock("@/lib/auth", () => ({ signToken: jest.fn(), setAuthCookie: jest.fn() }))
    jest.doMock("bcryptjs", () => ({ compare: jest.fn(), hash: jest.fn() }))
    process.env.RATE_LIMIT_STORE = "redis-broken"
    const rl = jest.requireActual("@/lib/rate-limit") as typeof import("@/lib/rate-limit")
    const spy = jest.spyOn(rl.limiters.login, "check").mockResolvedValue({ allowed: false, retryAfterSeconds: 0, unavailable: true })
    const { POST } = await import("@/app/api/auth/login/route")

    const response = await POST(
      new NextRequest("http://localhost/api/auth/login", { method: "POST", body: JSON.stringify({ email: "a@b.co", password: "x" }) }),
    )

    expect(response.status).toBe(503)
    spy.mockRestore()
    delete process.env.RATE_LIMIT_STORE
  })
})
