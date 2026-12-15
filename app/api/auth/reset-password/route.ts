import { NextResponse } from "next/server"
import bcrypt from "bcryptjs"
import { consumeResetToken } from "@/lib/password-reset"

export async function POST(request: Request) {
  try {
    const { token, password } = await request.json()

    if (!token || !password) {
      return NextResponse.json({ error: "Token and password are required" }, { status: 400 })
    }

    const hashedPassword = await bcrypt.hash(password, 12)

    // Unknown, expired and already-used tokens are indistinguishable on purpose.
    const consumed = await consumeResetToken(token, hashedPassword)
    if (!consumed) {
      return NextResponse.json({ error: "Invalid or expired token" }, { status: 400 })
    }

    return NextResponse.json({ message: "Password reset successfully" })
  } catch (error) {
    console.error("Reset password error:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
