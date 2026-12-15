import type Stripe from "stripe"

import { prisma } from "@/lib/prisma"
import { getStripe } from "@/lib/stripe"
import { NotFoundError } from "@/lib/errors"
import { ValidationError } from "@/lib/validation"

/**
 * Creates a Stripe payment intent for an order that already exists. The amount is
 * read from the order, so there is one total; the intent carries the order id so
 * the webhook knows what to settle. Scoped by userId: you can only pay for your
 * own order.
 */
export async function createPaymentIntentForOrder(userId: string, orderId: string): Promise<string | null> {
  const order = await prisma.order.findFirst({
    where: { id: orderId, userId },
    select: { id: true, total: true, status: true },
  })

  if (!order) throw new NotFoundError("Order not found")

  if (order.status !== "pending") {
    throw new ValidationError(`This order is already ${order.status}`)
  }

  const paymentIntent = await getStripe().paymentIntents.create({
    // Stripe works in the smallest currency unit, so this is cents.
    amount: Math.round(order.total * 100),
    currency: "usd",
    automatic_payment_methods: { enabled: true },
    // The webhook has nothing else to identify the order by.
    metadata: { orderId: order.id, userId },
  })

  return paymentIntent.client_secret
}

/** Applies a verified Stripe event. Events this app has no opinion about are ignored. */
export async function handleStripeEvent(event: Stripe.Event): Promise<void> {
  switch (event.type) {
    case "payment_intent.succeeded":
      await markOrderPaid(event.data.object)
      break

    case "payment_intent.payment_failed":
      await markOrderFailed(event.data.object)
      break

    default:
      break
  }
}

async function markOrderPaid(intent: Stripe.PaymentIntent): Promise<void> {
  const orderId = intent.metadata?.orderId

  if (!orderId) {
    console.error(`payment_intent ${intent.id} arrived with no orderId in metadata`)
    return
  }

  // Stripe delivers at least once, and will redeliver on any non-2xx, so the same
  // event can arrive several times. Scoping the update to orders that are still
  // pending makes a repeat delivery a no-op instead of a second state change.
  await prisma.order.updateMany({
    where: { id: orderId, status: "pending" },
    data: { status: "paid" },
  })
}

async function markOrderFailed(intent: Stripe.PaymentIntent): Promise<void> {
  const orderId = intent.metadata?.orderId

  if (!orderId) return

  // Releasing the reserved stock and marking the order failed have to happen
  // together, or the stock stays held against an order nobody will pay for.
  await prisma.$transaction(async (tx) => {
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
  })
}
