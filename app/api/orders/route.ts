import { NextResponse, type NextRequest } from "next/server"

import { errorResponse, HttpError, requireAuth } from "@/lib/api/http"
import { listOrdersForUser, placeOrder } from "@/lib/services/orders"
import { parseCartItems, parsePaymentMethod, parseShippingDetails, readJsonBody } from "@/lib/validation"

export async function GET(request: NextRequest) {
  try {
    const authUser = await requireAuth(request)

    // Orders are always read for the signed-in user. The userId query parameter is
    // only honoured when it matches, so it cannot be used to read anyone else's.
    const userId = new URL(request.url).searchParams.get("userId")
    if (userId && userId !== authUser.userId) {
      throw new HttpError(403, "Forbidden")
    }

    return NextResponse.json(await listOrdersForUser(authUser.userId))
  } catch (error) {
    return errorResponse(error, "GET orders error")
  }
}

export async function POST(request: NextRequest) {
  try {
    const authUser = await requireAuth(request)

    const body = (await readJsonBody(request)) as Record<string, unknown>
    const order = await placeOrder(authUser.userId, {
      items: parseCartItems(body.items),
      shippingDetails: parseShippingDetails(body.shippingDetails),
      paymentMethod: parsePaymentMethod(body.paymentMethod),
    })

    return NextResponse.json(order, { status: 201 })
  } catch (error) {
    return errorResponse(error, "POST orders error")
  }
}
