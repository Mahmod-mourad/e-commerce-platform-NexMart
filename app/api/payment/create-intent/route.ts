import { NextResponse, type NextRequest } from "next/server"

import { errorResponse, requireAuth } from "@/lib/api/http"
import { createPaymentIntentForOrder } from "@/lib/services/payments"
import { ValidationError, readJsonBody } from "@/lib/validation"

/**
 * Creates a Stripe payment intent for an order that already exists, so there is
 * one total and the intent carries the order id for the webhook.
 */
export async function POST(request: NextRequest) {
  try {
    const authUser = await requireAuth(request)

    const body = (await readJsonBody(request)) as Record<string, unknown>
    const orderId = body.orderId

    if (typeof orderId !== "string" || orderId.trim() === "") {
      throw new ValidationError("orderId is required")
    }

    const clientSecret = await createPaymentIntentForOrder(authUser.userId, orderId)

    return NextResponse.json({ client_secret: clientSecret })
  } catch (error) {
    return errorResponse(error, "Create payment intent error")
  }
}
