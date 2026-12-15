import { clientIp, limiters, rateLimitResponse } from "@/lib/rate-limit"
import { NextResponse, type NextRequest } from "next/server"

import { prisma } from "@/lib/prisma"
import { ValidationError } from "@/lib/validation"
import { parseJson } from "@/lib/api/parse"
import { newsletterSchema } from "@/lib/schemas"

/**
 * Newsletter signup. The footer form had no endpoint behind it — it showed a
 * success message after a timeout and stored nothing.
 */
export async function POST(request: NextRequest) {
  const limit = await limiters.newsletter.check(clientIp(request))
  if (!limit.allowed) return rateLimitResponse(limit.retryAfterSeconds)

  try {
    const { email: normalised } = await parseJson(request, newsletterSchema)

    // Signing up twice is not an error worth showing a visitor, so this upserts
    // and reports success either way.
    await prisma.newsletterSubscriber.upsert({
      where: { email: normalised },
      update: {},
      create: { email: normalised },
    })

    return NextResponse.json({ success: true })
  } catch (error) {
    if (error instanceof ValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 })
    }

    console.error("Newsletter signup error:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
