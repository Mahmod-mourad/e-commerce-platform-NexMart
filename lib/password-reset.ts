import { createHash, randomBytes } from "crypto"

import { prisma } from "@/lib/prisma"

/** How long a reset link works. One hour limits the window a leaked email is useful. */
export const RESET_TOKEN_TTL_MS = 60 * 60 * 1000

/**
 * Only this digest is stored. The raw token exists in the email and in the user's
 * browser; a database leak (or a read-only SQL injection) therefore cannot be
 * turned into account takeovers. A fast hash is right here: the token is 256 bits
 * of randomness, so there is nothing to brute-force, unlike a password.
 */
export function hashResetToken(raw: string): string {
  return createHash("sha256").update(raw).digest("hex")
}

/** Creates a fresh token for the user (replacing any earlier one) and returns the raw value to email. */
export async function issueResetToken(userId: string): Promise<string> {
  const raw = randomBytes(32).toString("hex")

  await prisma.$transaction([
    prisma.passwordResetToken.deleteMany({ where: { userId } }),
    prisma.passwordResetToken.create({
      data: { tokenHash: hashResetToken(raw), userId, expiresAt: new Date(Date.now() + RESET_TOKEN_TTL_MS) },
    }),
  ])

  return raw
}

/**
 * Spends a reset token: sets the new password hash and deletes the token(s) in
 * one transaction. Returns false (and changes nothing) if the token is unknown,
 * expired or already used.
 *
 * Single use under concurrency: the token row is deleted with `deleteMany` keyed
 * on its id and the delete count is checked. Two requests racing with the same
 * token both find the row, but only one delete removes it; the other sees count 0
 * and stops.
 */
export async function consumeResetToken(raw: string, newPasswordHash: string): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const token = await tx.passwordResetToken.findFirst({
      where: { tokenHash: hashResetToken(raw), expiresAt: { gt: new Date() } },
    })
    if (!token) return false

    const spent = await tx.passwordResetToken.deleteMany({ where: { id: token.id } })
    if (spent.count !== 1) return false

    await tx.user.update({ where: { id: token.userId }, data: { password: newPasswordHash } })
    // Any other outstanding link for this user is void once the password changed.
    await tx.passwordResetToken.deleteMany({ where: { userId: token.userId } })
    return true
  })
}
