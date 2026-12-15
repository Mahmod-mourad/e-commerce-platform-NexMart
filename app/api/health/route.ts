import { NextResponse } from "next/server"

import { prisma } from "@/lib/prisma"

export const dynamic = "force-dynamic"

/**
 * Liveness plus a database check, for load balancers, the Docker healthcheck and
 * uptime monitors. Public by design, so it reports only up/down and never error
 * details, versions or configuration.
 */
export async function GET() {
  try {
    await prisma.$queryRaw`SELECT 1`
    return NextResponse.json({ status: "ok", database: "up" }, { headers: { "Cache-Control": "no-store" } })
  } catch (error) {
    console.error("Health check: database unreachable:", error)
    return NextResponse.json(
      { status: "degraded", database: "down" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    )
  }
}
