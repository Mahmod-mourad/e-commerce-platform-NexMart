import { dbReachable, describeDb } from "@/test-support/db"
import { prisma } from "@/lib/prisma"
import { PrismaRateLimitStore } from "@/lib/rate-limit"

describeDb("PrismaRateLimitStore (real PostgreSQL)", (it) => {
  const store = new PrismaRateLimitStore()
  const key = () => `test:${Math.random().toString(36).slice(2)}`

  afterAll(async () => {
    if (await dbReachable()) {
      await prisma.rateLimitBucket.deleteMany({ where: { key: { startsWith: "test:" } } })
    }
    await prisma.$disconnect()
  })

  it("counts hits within a window", async () => {
    const k = key()

    expect((await store.hit(k, 60_000)).count).toBe(1)
    expect((await store.hit(k, 60_000)).count).toBe(2)
    const third = await store.hit(k, 60_000)
    expect(third.count).toBe(3)
    expect(third.resetInMs).toBeGreaterThan(0)
    expect(third.resetInMs).toBeLessThanOrEqual(60_000)
  })

  it("starts a fresh window once the old one has expired", async () => {
    const k = key()
    await store.hit(k, 60_000)
    await prisma.rateLimitBucket.update({ where: { key: k }, data: { resetAt: new Date(Date.now() - 1000) } })

    expect((await store.hit(k, 60_000)).count).toBe(1)
  })

  it("does not lose counts under concurrent hits", async () => {
    const k = key()

    const results = await Promise.all(Array.from({ length: 20 }, () => store.hit(k, 60_000)))

    expect(results.map((r) => r.count).sort((a, b) => a - b)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1))
  })
})
