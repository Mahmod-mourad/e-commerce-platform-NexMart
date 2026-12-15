import { NextResponse, type NextRequest } from "next/server"
import type Stripe from "stripe"

import { getStripe } from "@/lib/stripe"

import { prisma } from "@/lib/prisma"
import { toCents } from "@/lib/money"
import type { Prisma } from "@prisma/client"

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
    // The event id is inserted in the same transaction as the state change.
    // Stripe delivers at least once, so a redelivered event hits the primary key,
    // inserts nothing, and the handler is skipped; a failed handler rolls the
    // insert back so the retry is processed normally.
    const outcome = await prisma.$transaction(async (tx) => {
      const recorded = await tx.stripeEvent.createMany({
        data: [{ id: event.id, type: event.type }],
        skipDuplicates: true,
      })
      if (recorded.count === 0) return "duplicate" as const

      switch (event.type) {
        case "payment_intent.succeeded":
          await markOrderPaid(tx, event.data.object)
          break

        case "payment_intent.payment_failed":
          await markOrderFailed(tx, event.data.object)
          break

        default:
          // Everything else is acknowledged and ignored. Returning an error would
          // make Stripe retry an event this app has no opinion about.
          break
      }
      return "processed" as const
    })

    return NextResponse.json({ received: true, duplicate: outcome === "duplicate" })
  } catch (error) {
    // A non-2xx tells Stripe to retry, which is what we want if the database was
    // briefly unavailable.
    console.error(`Failed to handle ${event.type}:`, error)
    return NextResponse.json({ error: "Handler failed" }, { status: 500 })
  }
}

type Tx = Prisma.TransactionClient

async function markOrderPaid(tx: Tx, intent: Stripe.PaymentIntent): Promise<void> {
  const orderId = intent.metadata?.orderId

  if (!orderId) {
    console.error(`payment_intent ${intent.id} arrived with no orderId in metadata`)
    return
  }

  const order = await tx.order.findUnique({
    where: { id: orderId },
    select: { id: true, status: true, total: true },
  })

  if (!order) {
    console.error(`payment_intent ${intent.id} refers to unknown order ${orderId}`)
    return
  }

  if (order.status !== "pending") {
    console.error(`Order ${orderId} is already ${order.status}; ignoring payment_intent ${intent.id}`)
    return
  }

  // The metadata orderId is whatever the creator of the intent put there. Money
  // that does not match the order total, to the cent and in the right currency,
  // must not settle it.
  if (intent.currency !== "usd" || intent.amount !== toCents(order.total)) {
    console.error(
      `payment_intent ${intent.id} amount mismatch for order ${orderId}: ` +
        `got ${intent.amount} ${intent.currency}, expected ${toCents(order.total)} usd. Left pending.`,
    )
    return
  }

  // Still scoped to pending, so even without the event table a concurrent
  // delivery cannot settle the order twice.
  await tx.order.updateMany({
    where: { id: orderId, status: "pending" },
    data: { status: "paid" },
  })
}

async function markOrderFailed(tx: Tx, intent: Stripe.PaymentIntent): Promise<void> {
  const orderId = intent.metadata?.orderId

  if (!orderId) return

  // Releasing the reserved stock and marking the order failed happen in the same
  // transaction as the event record, so the stock is returned exactly once.
  const order = await tx.order.findFirst({
    where: { id: orderId, status: "pending" },
    include: { items: true },
  })

  if (!order) return

  for (const item of order.items) {
    await tx.product.update({
      where: { id: item.productId },
      data: { stock: { increment: item.quantity } },
    })
  }

  await tx.order.update({
    where: { id: order.id },
    data: { status: "payment_failed" },
  })
}
