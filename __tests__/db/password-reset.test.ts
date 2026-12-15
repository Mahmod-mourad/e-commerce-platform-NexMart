import { createHash } from "crypto"

import { dbReachable, describeDb } from "@/test-support/db"
import { prisma } from "@/lib/prisma"
import { consumeResetToken, hashResetToken, issueResetToken, RESET_TOKEN_TTL_MS } from "@/lib/password-reset"

describeDb("password reset tokens (real PostgreSQL)", (it) => {
  const email = `reset-${Date.now()}@example.com`
  let userId = ""

  beforeAll(async () => {
    if (!(await dbReachable())) return
    userId = (await prisma.user.create({ data: { name: "Reset Test", email, password: "old-hash" } })).id
  })

  afterAll(async () => {
    if (await dbReachable()) await prisma.user.deleteMany({ where: { email } })
    await prisma.$disconnect()
  })

  it("stores only a SHA-256 hash, never the token that goes in the email", async () => {
    const raw = await issueResetToken(userId)

    const rows = await prisma.passwordResetToken.findMany({ where: { userId } })

    expect(rows).toHaveLength(1)
    expect(rows[0].tokenHash).toBe(createHash("sha256").update(raw).digest("hex"))
    expect(JSON.stringify(rows)).not.toContain(raw)
    expect(raw).toMatch(/^[0-9a-f]{64}$/)
  })

  it("sets a one hour expiry", async () => {
    await issueResetToken(userId)
    const [row] = await prisma.passwordResetToken.findMany({ where: { userId } })

    const ttl = row.expiresAt.getTime() - Date.now()
    expect(RESET_TOKEN_TTL_MS).toBe(60 * 60 * 1000)
    expect(ttl).toBeGreaterThan(RESET_TOKEN_TTL_MS - 5000)
    expect(ttl).toBeLessThanOrEqual(RESET_TOKEN_TTL_MS)
  })

  it("replaces the user's earlier token when a new one is issued", async () => {
    const first = await issueResetToken(userId)
    const second = await issueResetToken(userId)

    expect(await consumeResetToken(first, "h1")).toBe(false)
    expect(await consumeResetToken(second, "h2")).toBe(true)
  })

  it("is single use: the second attempt with the same token fails", async () => {
    const raw = await issueResetToken(userId)

    expect(await consumeResetToken(raw, "new-hash-1")).toBe(true)
    expect(await consumeResetToken(raw, "new-hash-2")).toBe(false)

    const user = await prisma.user.findUnique({ where: { id: userId } })
    expect(user?.password).toBe("new-hash-1")
  })

  it("lets exactly one of several concurrent attempts win", async () => {
    const raw = await issueResetToken(userId)

    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => consumeResetToken(raw, `race-${i}`)))

    expect(results.filter(Boolean)).toHaveLength(1)
  })

  it("rejects an expired token and leaves the password alone", async () => {
    const raw = await issueResetToken(userId)
    await prisma.passwordResetToken.updateMany({ where: { userId }, data: { expiresAt: new Date(Date.now() - 1000) } })
    await prisma.user.update({ where: { id: userId }, data: { password: "untouched" } })

    expect(await consumeResetToken(raw, "attacker")).toBe(false)
    expect((await prisma.user.findUnique({ where: { id: userId } }))?.password).toBe("untouched")
  })

  it("does not accept the stored hash as if it were the token", async () => {
    const raw = await issueResetToken(userId)

    expect(await consumeResetToken(hashResetToken(raw), "attacker")).toBe(false)
  })

  it("rejects unknown tokens", async () => {
    expect(await consumeResetToken("0".repeat(64), "x")).toBe(false)
  })
})
