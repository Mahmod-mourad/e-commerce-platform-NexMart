import { clientIp, limiters, rateLimitResponse } from "@/lib/rate-limit"
import { NextResponse, type NextRequest } from "next/server"
import bcrypt from "bcryptjs"
import { prisma } from "@/lib/prisma"
import { signToken, setAuthCookie } from "@/lib/auth"

// A valid bcrypt hash (cost 12) of a random string; only ever compared against.
const DUMMY_HASH = "$2b$12$B/fJx6N8n6y88cIQFhUHy.haRPxgBIGZ.NQz0YQb8cp/AY50XTezK"

export async function POST(request: NextRequest) {
  const limit = await limiters.login.check(clientIp(request))
  if (!limit.allowed) return rateLimitResponse(limit.retryAfterSeconds)

  try {
    const { email, password } = await request.json()

    if (!email || !password) {
      return NextResponse.json({ error: "Email and password are required" }, { status: 400 })
    }

    // Per-account budget as well as per-IP, so one address cannot hammer one user
    // and many addresses cannot hammer one user for free.
    const accountLimit = await limiters.loginByEmail.check(String(email).toLowerCase())
    if (!accountLimit.allowed) return rateLimitResponse(accountLimit.retryAfterSeconds)

    const user = await prisma.user.findUnique({ where: { email } })

    // Always run one bcrypt comparison, even for an unknown email. Returning early
    // makes "no such user" measurably faster than "wrong password", which tells an
    // attacker which emails have accounts.
    const isValid = await bcrypt.compare(password, user?.password ?? DUMMY_HASH)
    if (!user || !isValid) {
      return NextResponse.json({ error: "Invalid credentials" }, { status: 401 })
    }

    const token = await signToken({ userId: user.id, email: user.email, role: user.role })
    await setAuthCookie(token)

    return NextResponse.json({
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
    })
  } catch (error) {
    console.error("Login error:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
