import { PrismaClient } from "@prisma/client"

/**
 * Helpers for tests that need a real PostgreSQL (the CI service, or a local one).
 *
 * `describeDb` runs the suite when the database is reachable and skips it
 * otherwise, so `npm test` still works on a laptop without Postgres. Set
 * REQUIRE_DB=1 (CI does) to make an unreachable database a failure instead of a
 * silent skip.
 */
let reachable: Promise<boolean> | null = null

export function dbReachable(): Promise<boolean> {
  if (!reachable) {
    reachable = (async () => {
      if (!process.env.DATABASE_URL) return false
      const client = new PrismaClient()
      try {
        await client.$queryRaw`SELECT 1`
        return true
      } catch {
        return false
      } finally {
        await client.$disconnect()
      }
    })()
  }
  return reachable
}

type TestFn = (name: string, fn: () => Promise<void> | void, timeout?: number) => void

/** The suite receives a guarded `it` that is a no-op when the database is missing. */
export function describeDb(name: string, suite: (it: TestFn) => void): void {
  describe(name, () => {
    let available = false

    beforeAll(async () => {
      available = await dbReachable()
      if (!available && process.env.REQUIRE_DB === "1") {
        throw new Error("REQUIRE_DB=1 but the database is not reachable")
      }
    })

    suite((title, fn, timeout) =>
      it(
        title,
        async () => {
          if (available) await fn()
        },
        timeout,
      ),
    )
  })
}
