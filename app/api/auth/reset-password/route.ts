import { NextResponse } from "next/server"
import bcrypt from "bcryptjs"
import { consumeResetToken } from "@/lib/password-reset"
import { ValidationError } from "@/lib/validation"
import { parseJson } from "@/lib/api/parse"
import { resetPasswordSchema } from "@/lib/schemas"

export async function POST(request: Request) {
  try {
    const { token, password } = await parseJson(request, resetPasswordSchema)

    const hashedPassword = await bcrypt.hash(password, 12)

    // Unknown, expired and already-used tokens are indistinguishable on purpose.
    const consumed = await consumeResetToken(token, hashedPassword)
    if (!consumed) {
      return NextResponse.json({ error: "Invalid or expired token" }, { status: 400 })
    }

    return NextResponse.json({ message: "Password reset successfully" })
  } catch (error) {
    if (error instanceof ValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 })
    }

    console.error("Reset password error:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
