import { NextResponse, type NextRequest } from "next/server"
import Redis, { type RedisOptions } from "ioredis"

import { prisma } from "@/lib/prisma"

/**
 * Fixed-window rate limiting behind a small store interface.
 *
 * The app runs on serverless functions, where every instance has its own memory,
 * so a limit kept in a Map is per-instance and an attacker who lands on a cold
 * instance gets a fresh budget. The default store in production is therefore
 * PostgreSQL (one atomic upsert per hit), which every instance shares. The
 * in-memory store is the default in development and tests, and is what you would
 * use on a single long-running server. Swap the store with RATE_LIMIT_STORE
 * ("memory" | "database" | "off") or by passing your own RateLimitStore (Redis, etc.).
 *
 * Limits: this is a fixed window, so a client can burst up to 2x the limit across
 * a window boundary, and the limit is keyed by IP, which a determined attacker
 * with many addresses can spread across. It slows credential stuffing and form
 * spam; it is not a DDoS defence.
 */

export interface RateLimitHit {
  count: number
  /** Milliseconds until the window resets. */
  resetInMs: number
}

export interface RateLimitStore {
  hit(key: string, windowMs: number): Promise<RateLimitHit>
}

export class MemoryRateLimitStore implements RateLimitStore {
  private buckets = new Map<string, { count: number; resetAt: number }>()

  constructor(
    private now: () => number = Date.now,
    private sweepThreshold = 5000,
  ) {}

  async hit(key: string, windowMs: number): Promise<RateLimitHit> {
    const now = this.now()
    if (this.buckets.size >= this.sweepThreshold) this.sweep(now)

    const current = this.buckets.get(key)
    if (!current || current.resetAt <= now) {
      const fresh = { count: 1, resetAt: now + windowMs }
      this.buckets.set(key, fresh)
      return { count: 1, resetInMs: windowMs }
    }

    current.count += 1
    return { count: current.count, resetInMs: current.resetAt - now }
  }

  size(): number {
    return this.buckets.size
  }

  private sweep(now: number): void {
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= now) this.buckets.delete(key)
    }
  }
}

/** Shared across serverless instances; one atomic statement per hit. */
export class PrismaRateLimitStore implements RateLimitStore {
  async hit(key: string, windowMs: number): Promise<RateLimitHit> {
    // All time arithmetic uses the database clock, so instances with drifting
    // clocks agree on when a window ends.
    const rows = await prisma.$queryRaw<{ count: number; resetInMs: number }[]>`
      INSERT INTO "RateLimitBucket" ("key", "count", "resetAt")
      VALUES (${key}, 1, now() + ${windowMs} * interval '1 millisecond')
      ON CONFLICT ("key") DO UPDATE SET
        "count" = CASE WHEN "RateLimitBucket"."resetAt" <= now() THEN 1 ELSE "RateLimitBucket"."count" + 1 END,
        "resetAt" = CASE
          WHEN "RateLimitBucket"."resetAt" <= now() THEN now() + ${windowMs} * interval '1 millisecond'
          ELSE "RateLimitBucket"."resetAt"
        END
      RETURNING "count", (EXTRACT(EPOCH FROM ("resetAt" - now())) * 1000)::float8 AS "resetInMs"`

    return { count: Number(rows[0].count), resetInMs: Number(rows[0].resetInMs) }
  }
}

/**
 * Shared counters in Redis: the preferred store when REDIS_URL is set. One Lua
 * script does INCR + PEXPIRE + PTTL atomically, so concurrent instances cannot
 * lose a count or leave a key without an expiry.
 */
const REDIS_HIT_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then redis.call('PEXPIRE', KEYS[1], ARGV[1]); ttl = tonumber(ARGV[1]) end
return { count, ttl }
`

export class RedisRateLimitStore implements RateLimitStore {
  private client: Redis

  constructor(url: string, options: RedisOptions = {}) {
    this.client = new Redis(url, {
      // A limiter must answer quickly or give up: no endless retry queue behind a
      // dead Redis, so auth routes fail (closed) promptly instead of hanging.
      maxRetriesPerRequest: 1,
      enableOfflineQueue: true,
      connectTimeout: 2000,
      commandTimeout: 1000,
      retryStrategy: (attempt) => Math.min(attempt * 200, 2000),
      ...options,
    })
    this.client.on("error", () => {
      // Surfaced per call through hit(); an unhandled 'error' event would crash the process.
    })
  }

  async hit(key: string, windowMs: number): Promise<RateLimitHit> {
    const [count, ttl] = (await this.client.eval(REDIS_HIT_SCRIPT, 1, `rl:${key}`, windowMs)) as [number, number]
    return { count: Number(count), resetInMs: Number(ttl) }
  }

  async close(): Promise<void> {
    await this.client.quit().catch(() => this.client.disconnect())
  }
}

/** Never limits. The default under NODE_ENV=test so route tests do not share one IP bucket. */
export class NoopRateLimitStore implements RateLimitStore {
  async hit(_key: string, windowMs: number): Promise<RateLimitHit> {
    return { count: 1, resetInMs: windowMs }
  }
}

let defaultStore: RateLimitStore | null = null

/**
 * Store selection:
 * - RATE_LIMIT_STORE = "redis" | "database" | "memory" | "off" wins when set.
 * - Under NODE_ENV=test the default is "off", whatever REDIS_URL says, so route
 *   tests never share counters or need a server.
 * - Otherwise REDIS_URL set -> Redis.
 * - Otherwise PostgreSQL in production (the documented fallback), memory in
 *   development.
 */
export function getDefaultStore(): RateLimitStore {
  if (!defaultStore) {
    const env = process.env.NODE_ENV
    const redisUrl = process.env.REDIS_URL
    const choice =
      process.env.RATE_LIMIT_STORE ??
      (env === "test" ? "off" : redisUrl ? "redis" : env === "production" ? "database" : "memory")
    if (choice === "redis" && !redisUrl) throw new Error("RATE_LIMIT_STORE=redis needs REDIS_URL")
    defaultStore =
      choice === "redis"
        ? new RedisRateLimitStore(redisUrl!)
        : choice === "database"
          ? new PrismaRateLimitStore()
          : choice === "memory"
            ? new MemoryRateLimitStore()
            : new NoopRateLimitStore()
  }
  return defaultStore
}

/** Test seam: forget the cached store so the next call re-reads the environment. */
export function resetDefaultStore(): void {
  if (defaultStore instanceof RedisRateLimitStore) void defaultStore.close()
  defaultStore = null
}

export interface RateLimitResult {
  allowed: boolean
  retryAfterSeconds: number
  /** True when the store failed and the request was blocked because of it (fail closed). */
  unavailable?: boolean
}

export interface RateLimiter {
  check(identifier: string): Promise<RateLimitResult>
}

export function createRateLimiter(options: {
  scope: string
  limit: number
  windowMs: number
  store?: RateLimitStore
  /**
   * What to do when the store errors. "closed" (default) blocks the request: for
   * login, registration and password reset an outage must not switch the brute
   * force protection off. "open" lets it through and is for low-risk routes.
   */
  failMode?: "closed" | "open"
}): RateLimiter {
  const { scope, limit, windowMs } = options
  const failMode = options.failMode ?? "closed"

  return {
    async check(identifier) {
      try {
        const store = options.store ?? getDefaultStore()
        const { count, resetInMs } = await store.hit(`${scope}:${identifier}`, windowMs)
        if (count <= limit) return { allowed: true, retryAfterSeconds: 0 }
        return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(resetInMs / 1000)) }
      } catch (error) {
        console.error(`rate limiter "${scope}" unavailable, failing ${failMode}:`, error)
        return failMode === "open"
          ? { allowed: true, retryAfterSeconds: 0 }
          : { allowed: false, retryAfterSeconds: 0, unavailable: true }
      }
    },
  }
}

/**
 * The caller's address. x-forwarded-for is set by the platform proxy (Vercel,
 * most load balancers) and its first entry is the client; if the app is ever run
 * without a trusted proxy in front, that header is attacker-controlled.
 */
export function clientIp(request: NextRequest): string {
  const forwarded = request.headers.get("x-forwarded-for")
  if (forwarded) return forwarded.split(",")[0].trim()
  return request.headers.get("x-real-ip")?.trim() || "unknown"
}

export function rateLimitResponse(result: number | RateLimitResult): NextResponse {
  if (typeof result === "object" && result.unavailable) {
    return NextResponse.json(
      { error: "Service temporarily unavailable. Please try again shortly." },
      { status: 503, headers: { "Retry-After": "30" } },
    )
  }
  const retryAfterSeconds = typeof result === "number" ? result : result.retryAfterSeconds
  return NextResponse.json(
    { error: "Too many requests. Please try again later." },
    { status: 429, headers: { "Retry-After": String(retryAfterSeconds) } },
  )
}

// Budgets per route. Chosen to be invisible to a person and painful to a script.
const MINUTE = 60_000
export const limiters = {
  login: createRateLimiter({ scope: "login", limit: 10, windowMs: 15 * MINUTE }),
  loginByEmail: createRateLimiter({ scope: "login-email", limit: 5, windowMs: 15 * MINUTE }),
  register: createRateLimiter({ scope: "register", limit: 5, windowMs: 60 * MINUTE }),
  forgotPassword: createRateLimiter({ scope: "forgot-password", limit: 5, windowMs: 60 * MINUTE }),
  // A newsletter signup is not worth locking visitors out over a store outage.
  newsletter: createRateLimiter({ scope: "newsletter", limit: 5, windowMs: 60 * MINUTE, failMode: "open" }),
}
