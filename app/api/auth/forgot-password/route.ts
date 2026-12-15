import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { issueResetToken } from "@/lib/password-reset"
import { sendPasswordResetEmail } from "@/lib/email"

export async function POST(request: Request) {
  try {
    const { email } = await request.json()

    if (!email) {
      return NextResponse.json({ error: "Email is required" }, { status: 400 })
    }

    const user = await prisma.user.findUnique({ where: { email } })

    // Don't reveal if user exists (security best practice)
    if (!user) {
      return NextResponse.json({ message: "If the email exists, a reset link has been sent" })
    }

    const token = await issueResetToken(user.id)

    const resetUrl = `${process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000"}/reset-password?token=${token}`
    await sendPasswordResetEmail(user.email, user.name, resetUrl)

    return NextResponse.json({ message: "If the email exists, a reset link has been sent" })
  } catch (error) {
    console.error("Forgot password error:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
