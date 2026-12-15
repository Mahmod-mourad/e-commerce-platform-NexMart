import Stripe from "stripe"

import { dbReachable, describeDb } from "@/test-support/db"
import { makeRun, request, SHIPPING } from "@/test-support/fixtures"
import { prisma } from "@/lib/prisma"

jest.mock("@/lib/email", () => ({ sendOrderConfirmation: jest.fn().mockResolvedValue(undefined) }))

import { POST as createOrder } from "@/app/api/orders/route"
import { POST as webhook } from "@/app/api/webhooks/stripe/route"
import { NextRequest } from "next/server"

const SECRET = "whsec_integration_test_secret"

/** A correctly signed Stripe webhook request: the real signature check runs. */
function signed(event: unknown): NextRequest {
  const payload = JSON.stringify(event)
  const header = Stripe.webhooks.generateTestHeaderString({ payload, secret: SECRET })
  return new NextRequest("http://localhost/api/webhooks/stripe", {
    method: "POST",
    headers: { "stripe-signature": header },
    body: payload,
  })
}

let seq = 0
const intentEvent = (type: string, orderId: string, cents: number, id = `evt_int_${Date.now()}_${++seq}`) => ({
  id,
  object: "event",
  type,
  data: { object: { id: `pi_${id}`, object: "payment_intent", amount: cents, currency: "usd", metadata: { orderId } } },
})

describeDb("Stripe webhook against a real database", (it) => {
  const run = makeRun("webhook")
  const stock = async (id: string) => (await prisma.product.findUniqueOrThrow({ where: { id } })).stock

  beforeAll(() => {
    process.env.STRIPE_WEBHOOK_SECRET = SECRET
    process.env.STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY || "sk_test_placeholder"
  })

  afterAll(async () => {
    if (await dbReachable()) await run.cleanup()
    await prisma.$disconnect()
  })

  async function pendingCardOrder(quantity = 2) {
    const product = await run.createProduct(10, 20)
    const { token } = await run.createUser()
    const response = await createOrder(
      request("/api/orders", {
        token,
        body: { items: [{ id: product.id, quantity }], shippingDetails: SHIPPING, paymentMethod: "credit_card" },
      }),
    )
    const order = (await response.json()) as { id: string }
    return { product, orderId: order.id, cents: quantity * 2000 }
  }

  const statusOf = async (id: string) => (await prisma.order.findUniqueOrThrow({ where: { id } })).status

  it("rejects an unsigned or wrongly signed request and changes nothing", async () => {
    const { orderId, cents } = await pendingCardOrder()
    const body = JSON.stringify(intentEvent("payment_intent.succeeded", orderId, cents))

    const forged = await webhook(
      new NextRequest("http://localhost/api/webhooks/stripe", {
        method: "POST",
        headers: { "stripe-signature": "t=1,v1=deadbeef" },
        body,
      }),
    )

    expect(forged.status).toBe(400)
    expect(await statusOf(orderId)).toBe("pending")
  })

  it("marks the order paid on a signed payment_intent.succeeded", async () => {
    const { orderId, cents } = await pendingCardOrder()

    const response = await webhook(signed(intentEvent("payment_intent.succeeded", orderId, cents)))

    expect(response.status).toBe(200)
    expect(await statusOf(orderId)).toBe("paid")
  })

  it("replaying the same event many times, even concurrently, still yields one paid order", async () => {
    const { orderId, cents } = await pendingCardOrder()
    const event = intentEvent("payment_intent.succeeded", orderId, cents)

    const responses = await Promise.all(Array.from({ length: 6 }, () => webhook(signed(event))))

    expect(responses.map((r) => r.status)).toEqual(Array(6).fill(200))
    expect(await statusOf(orderId)).toBe("paid")
  })

  it("a replayed payment_failed event returns the stock exactly once", async () => {
    const { product, orderId, cents } = await pendingCardOrder(3)
    expect(await stock(product.id)).toBe(7)
    const event = intentEvent("payment_intent.payment_failed", orderId, cents)

    await Promise.all(Array.from({ length: 5 }, () => webhook(signed(event))))
    await webhook(signed(event))

    expect(await statusOf(orderId)).toBe("payment_failed")
    expect(await stock(product.id)).toBe(10)
  })

  it("a failure arriving after the order was paid does not release its stock", async () => {
    const { product, orderId, cents } = await pendingCardOrder(2)
    await webhook(signed(intentEvent("payment_intent.succeeded", orderId, cents)))

    await webhook(signed(intentEvent("payment_intent.payment_failed", orderId, cents)))

    expect(await statusOf(orderId)).toBe("paid")
    expect(await stock(product.id)).toBe(8)
  })

  it("acknowledges event types it does not handle", async () => {
    const response = await webhook(signed({ id: "evt_other", object: "event", type: "customer.created", data: { object: {} } }))

    expect(response.status).toBe(200)
  })
})
