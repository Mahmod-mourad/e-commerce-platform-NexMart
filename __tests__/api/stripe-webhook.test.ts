import { NextRequest } from "next/server"

const constructEvent = jest.fn()

jest.mock("@/lib/stripe", () => ({
  getStripe: () => ({ webhooks: { constructEvent } }),
}))

jest.mock("@/lib/prisma", () => ({
  prisma: {
    order: { updateMany: jest.fn(), findFirst: jest.fn(), findUnique: jest.fn(), update: jest.fn() },
    product: { update: jest.fn() },
    stripeEvent: { createMany: jest.fn() },
    $transaction: jest.fn(),
  },
}))

import { POST } from "@/app/api/webhooks/stripe/route"
import { prisma } from "@/lib/prisma"

const ORDER_ID = "order-1"

function webhookRequest(body = "{}", signature: string | null = "t=1,v1=abc") {
  const headers = new Headers()
  if (signature) headers.set("stripe-signature", signature)

  return new NextRequest("http://localhost:3000/api/webhooks/stripe", {
    method: "POST",
    headers,
    body,
  })
}

let eventCounter = 0

function paymentIntent(overrides: Record<string, unknown> = {}) {
  return { id: "pi_123", amount: 200000, currency: "usd", metadata: { orderId: ORDER_ID }, ...overrides }
}

/** A Stripe event envelope; each call gets a fresh id unless one is given. */
function stripeEvent(type: string, object: unknown, id = `evt_${++eventCounter}`) {
  return { id, type, data: { object } }
}

describe("POST /api/webhooks/stripe", () => {
  beforeEach(() => {
    jest.clearAllMocks()
    process.env.STRIPE_WEBHOOK_SECRET = "whsec_test"
    ;(prisma.order.updateMany as jest.Mock).mockResolvedValue({ count: 1 })
    // A $2,000.00 pending order, matching paymentIntent()'s amount in cents.
    ;(prisma.order.findUnique as jest.Mock).mockResolvedValue({ id: ORDER_ID, status: "pending", total: "2000.00" })
    ;(prisma.stripeEvent.createMany as jest.Mock).mockResolvedValue({ count: 1 })
    ;(prisma.$transaction as jest.Mock).mockImplementation(async (work) =>
      work({
        order: prisma.order,
        product: prisma.product,
        stripeEvent: prisma.stripeEvent,
      }),
    )
  })

  describe("authenticity", () => {
    it("rejects a request with no signature header", async () => {
      const response = await POST(webhookRequest("{}", null))

      expect(response.status).toBe(400)
      expect(constructEvent).not.toHaveBeenCalled()
    })

    it("rejects a body whose signature does not verify", async () => {
      constructEvent.mockImplementation(() => {
        throw new Error("No signatures found matching the expected signature")
      })

      const response = await POST(webhookRequest())

      // This is the whole security boundary: anyone can POST to this URL, so a
      // forged body must never reach the handlers.
      expect(response.status).toBe(400)
      expect(prisma.order.updateMany).not.toHaveBeenCalled()
    })

    it("refuses to process anything when the signing secret is unset", async () => {
      delete process.env.STRIPE_WEBHOOK_SECRET

      const response = await POST(webhookRequest())

      expect(response.status).toBe(500)
      expect(constructEvent).not.toHaveBeenCalled()
    })
  })

  describe("payment_intent.succeeded", () => {
    beforeEach(() => {
      constructEvent.mockImplementation(() => stripeEvent("payment_intent.succeeded", paymentIntent()))
    })

    it("marks the order paid", async () => {
      const response = await POST(webhookRequest())

      expect(response.status).toBe(200)
      expect(prisma.order.updateMany).toHaveBeenCalledWith({
        where: { id: ORDER_ID, status: "pending" },
        data: { status: "paid" },
      })
    })

    it("only settles an order that is still pending", async () => {
      await POST(webhookRequest())

      // Stripe delivers at least once and retries on any non-2xx, so the same
      // event can arrive repeatedly. Scoping to pending makes a repeat a no-op
      // rather than a second state change.
      const call = (prisma.order.updateMany as jest.Mock).mock.calls[0][0]
      expect(call.where.status).toBe("pending")
    })

    it("acknowledges a delivery for an order that was already settled instead of erroring", async () => {
      ;(prisma.order.findUnique as jest.Mock).mockResolvedValue({ id: ORDER_ID, status: "paid", total: "2000.00" })

      const response = await POST(webhookRequest())

      // A non-2xx would make Stripe retry an event that is already handled.
      expect(response.status).toBe(200)
      expect(prisma.order.updateMany).not.toHaveBeenCalled()
    })

    it("does not mark the order paid when the intent amount differs from the order total", async () => {
      constructEvent.mockImplementation(() => stripeEvent("payment_intent.succeeded", paymentIntent({ amount: 100 })))
      const errors = jest.spyOn(console, "error").mockImplementation(() => {})

      const response = await POST(webhookRequest())

      // Paying $1.00 for a $2,000.00 order must never settle it.
      expect(response.status).toBe(200)
      expect(prisma.order.updateMany).not.toHaveBeenCalled()
      expect(errors).toHaveBeenCalledWith(expect.stringContaining("amount mismatch"))
      errors.mockRestore()
    })

    it("does not mark the order paid when the currency differs", async () => {
      constructEvent.mockImplementation(() => stripeEvent("payment_intent.succeeded", paymentIntent({ currency: "eur" })))
      const errors = jest.spyOn(console, "error").mockImplementation(() => {})

      await POST(webhookRequest())

      expect(prisma.order.updateMany).not.toHaveBeenCalled()
      errors.mockRestore()
    })

    it("compares exactly, so a one cent difference is a mismatch", async () => {
      constructEvent.mockImplementation(() => stripeEvent("payment_intent.succeeded", paymentIntent({ amount: 199999 })))
      const errors = jest.spyOn(console, "error").mockImplementation(() => {})

      await POST(webhookRequest())

      expect(prisma.order.updateMany).not.toHaveBeenCalled()
      errors.mockRestore()
    })

    it("ignores an intent with no order id rather than throwing", async () => {
      constructEvent.mockImplementation(() => stripeEvent("payment_intent.succeeded", paymentIntent({ metadata: {} })))
      const errors = jest.spyOn(console, "error").mockImplementation(() => {})

      const response = await POST(webhookRequest())

      expect(response.status).toBe(200)
      expect(prisma.order.updateMany).not.toHaveBeenCalled()
      errors.mockRestore()
    })
  })

  describe("idempotency on the Stripe event id", () => {
    it("records the event id with the state change, in one transaction", async () => {
      constructEvent.mockReturnValue(stripeEvent("payment_intent.succeeded", paymentIntent(), "evt_abc"))

      await POST(webhookRequest())

      expect(prisma.stripeEvent.createMany).toHaveBeenCalledWith({
        data: [{ id: "evt_abc", type: "payment_intent.succeeded" }],
        skipDuplicates: true,
      })
      expect(prisma.$transaction).toHaveBeenCalledTimes(1)
    })

    it("a replayed event id changes nothing and still returns 200", async () => {
      constructEvent.mockReturnValue(stripeEvent("payment_intent.succeeded", paymentIntent(), "evt_abc"))
      ;(prisma.stripeEvent.createMany as jest.Mock).mockResolvedValue({ count: 0 })

      const response = await POST(webhookRequest())

      expect(response.status).toBe(200)
      expect(prisma.order.findUnique).not.toHaveBeenCalled()
      expect(prisma.order.updateMany).not.toHaveBeenCalled()
    })

    it("a replayed payment_failed event does not release the stock twice", async () => {
      constructEvent.mockReturnValue(stripeEvent("payment_intent.payment_failed", paymentIntent(), "evt_fail"))
      ;(prisma.stripeEvent.createMany as jest.Mock).mockResolvedValue({ count: 0 })

      await POST(webhookRequest())

      expect(prisma.product.update).not.toHaveBeenCalled()
    })

    it("returns 500 so Stripe retries when the handler throws", async () => {
      constructEvent.mockReturnValue(stripeEvent("payment_intent.succeeded", paymentIntent()))
      ;(prisma.order.updateMany as jest.Mock).mockRejectedValue(new Error("db down"))
      const errors = jest.spyOn(console, "error").mockImplementation(() => {})

      const response = await POST(webhookRequest())

      expect(response.status).toBe(500)
      errors.mockRestore()
    })
  })

  describe("payment_intent.payment_failed", () => {
    beforeEach(() => {
      constructEvent.mockImplementation(() => stripeEvent("payment_intent.payment_failed", paymentIntent()))
    })

    it("returns the reserved stock and marks the order failed", async () => {
      ;(prisma.order.findFirst as jest.Mock).mockResolvedValue({
        id: ORDER_ID,
        items: [
          { productId: "p1", quantity: 2 },
          { productId: "p2", quantity: 1 },
        ],
      })

      const response = await POST(webhookRequest())

      expect(response.status).toBe(200)
      // Stock was decremented when the order was created; a failed payment has to
      // give it back or the items stay held against an order nobody will pay for.
      expect(prisma.product.update).toHaveBeenCalledWith({
        where: { id: "p1" },
        data: { stock: { increment: 2 } },
      })
      expect(prisma.product.update).toHaveBeenCalledWith({
        where: { id: "p2" },
        data: { stock: { increment: 1 } },
      })
      expect(prisma.order.update).toHaveBeenCalledWith({
        where: { id: ORDER_ID },
        data: { status: "payment_failed" },
      })
    })

    it("does nothing for an order that is no longer pending", async () => {
      ;(prisma.order.findFirst as jest.Mock).mockResolvedValue(null)

      const response = await POST(webhookRequest())

      expect(response.status).toBe(200)
      expect(prisma.product.update).not.toHaveBeenCalled()
      expect(prisma.order.update).not.toHaveBeenCalled()
    })
  })

  it("acknowledges event types it has no opinion about", async () => {
    constructEvent.mockReturnValue(stripeEvent("customer.created", {}))

    const response = await POST(webhookRequest())

    expect(response.status).toBe(200)
    expect(prisma.order.updateMany).not.toHaveBeenCalled()
  })
})
