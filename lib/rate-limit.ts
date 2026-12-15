import { NextResponse, type NextRequest } from "next/server"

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

/** Never limits. The default under NODE_ENV=test so route tests do not share one IP bucket. */
export class NoopRateLimitStore implements RateLimitStore {
  async hit(_key: string, windowMs: number): Promise<RateLimitHit> {
    return { count: 1, resetInMs: windowMs }
  }
}

let defaultStore: RateLimitStore | null = null

/**
 * RATE_LIMIT_STORE = "database" | "memory" | "off". Defaults: database in
 * production, memory in development, off under tests.
 */
export function getDefaultStore(): RateLimitStore {
  if (!defaultStore) {
    const env = process.env.NODE_ENV
    const choice = process.env.RATE_LIMIT_STORE ?? (env === "production" ? "database" : env === "test" ? "off" : "memory")
    defaultStore =
      choice === "database"
        ? new PrismaRateLimitStore()
        : choice === "memory"
          ? new MemoryRateLimitStore()
          : new NoopRateLimitStore()
  }
  return defaultStore
}

/** Test seam: forget the cached store so the next call re-reads the environment. */
export function resetDefaultStore(): void {
  defaultStore = null
}

export interface RateLimitResult {
  allowed: boolean
  retryAfterSeconds: number
}

export interface RateLimiter {
  check(identifier: string): Promise<RateLimitResult>
}

export function createRateLimiter(options: {
  scope: string
  limit: number
  windowMs: number
  store?: RateLimitStore
}): RateLimiter {
  const { scope, limit, windowMs } = options

  return {
    async check(identifier) {
      try {
        const store = options.store ?? getDefaultStore()
        const { count, resetInMs } = await store.hit(`${scope}:${identifier}`, windowMs)
        if (count <= limit) return { allowed: true, retryAfterSeconds: 0 }
        return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(resetInMs / 1000)) }
      } catch (error) {
        // A broken limiter must not take login down with it. This fails open and
        // is loud about it.
        console.error(`rate limiter "${scope}" unavailable, allowing request:`, error)
        return { allowed: true, retryAfterSeconds: 0 }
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

export function rateLimitResponse(retryAfterSeconds: number): NextResponse {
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
  newsletter: createRateLimiter({ scope: "newsletter", limit: 5, windowMs: 60 * MINUTE }),
}
