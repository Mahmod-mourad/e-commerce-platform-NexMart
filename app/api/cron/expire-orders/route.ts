import { NextResponse, type NextRequest } from "next/server"
import { timingSafeEqual } from "crypto"

import { expireStaleOrders } from "@/lib/order-expiry"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

function authorised(request: NextRequest, secret: string): boolean {
  const given = Buffer.from(request.headers.get("authorization") ?? "")
  const expected = Buffer.from(`Bearer ${secret}`)
  return given.length === expected.length && timingSafeEqual(given, expected)
}

/**
 * Entry point for a scheduler (cron, GitHub Actions, Vercel Cron...) to release
 * stock held by abandoned card orders. Idempotent, so running it every few
 * minutes or twice at once is fine. Orders are also expired lazily on read, so
 * this is a backstop, not a requirement.
 *
 * Requires `Authorization: Bearer $CRON_SECRET`; with no CRON_SECRET configured
 * the endpoint is disabled rather than open.
 */
export async function POST(request: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (!secret) {
    return NextResponse.json({ error: "Not configured" }, { status: 503 })
  }
  if (!authorised(request, secret)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  try {
    const expired = await expireStaleOrders({ limit: 500 })
    return NextResponse.json({ expired })
  } catch (error) {
    console.error("Expire orders job failed:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
