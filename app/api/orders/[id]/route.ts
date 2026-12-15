import { NextResponse, type NextRequest } from "next/server"

import { errorResponse, requireAuth } from "@/lib/api/http"
import { getOrderForUser } from "@/lib/services/orders"

/**
 * A single order. The order detail page had no endpoint to call, so it invented an
 * order in the browser from the id in the URL.
 */
export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const authUser = await requireAuth(request)
    const { id } = await context.params

    return NextResponse.json(await getOrderForUser(authUser, id))
  } catch (error) {
    return errorResponse(error, "GET order error")
  }
}
