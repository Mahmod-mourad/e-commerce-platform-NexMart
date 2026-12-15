import { clientIp, limiters, rateLimitResponse } from "@/lib/rate-limit"
import { NextResponse, type NextRequest } from "next/server"
import bcrypt from "bcryptjs"
import { prisma } from "@/lib/prisma"
import { signToken, setAuthCookie } from "@/lib/auth"
import { ValidationError } from "@/lib/validation"
import { parseJson } from "@/lib/api/parse"
import { registerSchema } from "@/lib/schemas"

export async function POST(request: NextRequest) {
  const limit = await limiters.register.check(clientIp(request))
  if (!limit.allowed) return rateLimitResponse(limit.retryAfterSeconds)

  try {
    const { name, email, password } = await parseJson(request, registerSchema)

    const existing = await prisma.user.findUnique({ where: { email } })
    if (existing) {
      return NextResponse.json({ error: "Unable to create an account with those details" }, { status: 409 })
    }

    const hashedPassword = await bcrypt.hash(password, 12)

    const user = await prisma.user.create({
      data: { name, email, password: hashedPassword },
    })

    const token = await signToken({ userId: user.id, email: user.email, role: user.role })
    await setAuthCookie(token)

    return NextResponse.json({
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
    })
  } catch (error) {
    if (error instanceof ValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 })
    }

    console.error("Register error:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
