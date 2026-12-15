import { clientIp, limiters, rateLimitResponse } from "@/lib/rate-limit"
import { NextResponse, type NextRequest } from "next/server"
import crypto from "crypto"
import { prisma } from "@/lib/prisma"
import { sendPasswordResetEmail } from "@/lib/email"
import { ValidationError } from "@/lib/validation"
import { parseJson } from "@/lib/api/parse"
import { forgotPasswordSchema } from "@/lib/schemas"

export async function POST(request: NextRequest) {
  const limit = await limiters.forgotPassword.check(clientIp(request))
  if (!limit.allowed) return rateLimitResponse(limit.retryAfterSeconds)

  try {
    const { email } = await parseJson(request, forgotPasswordSchema)

    const user = await prisma.user.findFirst({ where: { email: { equals: email, mode: "insensitive" } } })

    // Don't reveal if user exists (security best practice)
    if (!user) {
      return NextResponse.json({ message: "If the email exists, a reset link has been sent" })
    }

    // Delete existing tokens for this user
    await prisma.passwordResetToken.deleteMany({ where: { userId: user.id } })

    // Create new reset token (6 hours expiry)
    const token = crypto.randomBytes(32).toString("hex")
    const expiresAt = new Date(Date.now() + 6 * 60 * 60 * 1000)

    await prisma.passwordResetToken.create({
      data: { token, userId: user.id, expiresAt },
    })

    const resetUrl = `${process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000"}/reset-password?token=${token}`
    await sendPasswordResetEmail(user.email, user.name, resetUrl)

    return NextResponse.json({ message: "If the email exists, a reset link has been sent" })
  } catch (error) {
    if (error instanceof ValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 })
    }

    console.error("Forgot password error:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
