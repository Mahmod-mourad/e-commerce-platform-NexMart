import { NextResponse, type NextRequest } from "next/server"
import type Stripe from "stripe"

import { getStripe } from "@/lib/stripe"

import { handleStripeEvent } from "@/lib/services/payments"

/**
 * Stripe webhook.
 *
 * Without this, `POST /api/payment/create-intent` created a payment intent and
 * nothing ever heard back: the customer paid, Stripe recorded it, and the order
 * sat at "pending" forever. The browser cannot be the thing that confirms a
 * payment — it can lie, and it can also just close the tab after paying.
 *
 * Configure the endpoint in the Stripe dashboard against /api/webhooks/stripe,
 * and put the signing secret in STRIPE_WEBHOOK_SECRET.
 */


// Stripe needs the exact bytes it signed, so the body must not be parsed first.
export const runtime = "nodejs"

export async function POST(request: NextRequest) {
  const signature = request.headers.get("stripe-signature")
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET

  if (!webhookSecret) {
    console.error("STRIPE_WEBHOOK_SECRET is not set; refusing to process webhooks")
    return NextResponse.json({ error: "Webhook not configured" }, { status: 500 })
  }

  if (!signature) {
    return NextResponse.json({ error: "Missing stripe-signature header" }, { status: 400 })
  }

  const payload = await request.text()

  let event: Stripe.Event
  try {
    // This is the whole security boundary. Anyone can POST to this URL; only
    // Stripe can produce a body that verifies against the signing secret.
    event = getStripe().webhooks.constructEvent(payload, signature, webhookSecret)
  } catch (error) {
    console.error("Stripe signature verification failed:", error)
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 })
  }

  try {
    await handleStripeEvent(event)
    return NextResponse.json({ received: true })
  } catch (error) {
    // A non-2xx tells Stripe to retry, which is what we want if the database was
    // briefly unavailable.
    console.error(`Failed to handle ${event.type}:`, error)
    return NextResponse.json({ error: "Handler failed" }, { status: 500 })
  }
}
