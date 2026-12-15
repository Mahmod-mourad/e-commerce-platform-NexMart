/**
 * The checkout bug this guards against: the browser posted `{ amount }` to
 * /api/payment/create-intent while the route required `{ orderId }`, so card
 * payment could never start. Both sides now build and parse the request through
 * the same zod schemas, and this test drives the *real* route handlers with the
 * *real* client request builders so the two cannot drift apart again.
 */
import { NextRequest } from "next/server"

jest.mock("@/lib/prisma", () => ({
  prisma: {
    order: { findFirst: jest.fn(), create: jest.fn() },
    product: { findMany: jest.fn(), updateMany: jest.fn() },
    $transaction: jest.fn(),
  },
}))
jest.mock("@/lib/auth", () => ({ getAuthUser: jest.fn() }))
jest.mock("@/lib/email", () => ({ sendOrderConfirmation: jest.fn() }))

const paymentIntentsCreate = jest.fn()
jest.mock("@/lib/stripe", () => ({
  getStripe: () => ({ paymentIntents: { create: paymentIntentsCreate } }),
}))

import { POST as createOrder } from "@/app/api/orders/route"
import { POST as createIntent } from "@/app/api/payment/create-intent/route"
import { prisma } from "@/lib/prisma"
import { getAuthUser } from "@/lib/auth"
import {
  buildCreateOrderRequest,
  buildCreateIntentRequest,
  type CheckoutFormValues,
} from "@/lib/checkout-client"
import { createOrderSchema, createIntentSchema } from "@/lib/contracts"

const USER = { userId: "user-1", email: "nour@example.com", role: "user" }

const FORM: CheckoutFormValues = {
  fullName: "Nour Hassan",
  email: "nour@example.com",
  phone: "+201234567890",
  address: "12 Nile St",
  city: "Cairo",
  state: "Cairo",
  zipCode: "11511",
  country: "Egypt",
  paymentMethod: "credit_card",
  notes: "",
}

// What the cart context actually holds: far more than the API needs.
const CART = [
  { id: "p1", name: "Laptop", price: 1000, quantity: 2, image: "/x.png", category: "pc" },
]

function toNextRequest(path: string, init: { method: string; headers: Record<string, string>; body: string }) {
  return new NextRequest(`http://localhost${path}`, init)
}

let orderCreate: jest.Mock

beforeEach(() => {
  jest.clearAllMocks()
  ;(getAuthUser as jest.Mock).mockResolvedValue(USER)

  orderCreate = jest.fn(async ({ data }: { data: Record<string, unknown>; include: Record<string, unknown> }) => ({
    id: "order-1",
    ...data,
    items: [],
    user: { name: "Nour", email: USER.email },
  }))
  const tx = {
    product: {
      findMany: jest.fn().mockResolvedValue([{ id: "p1", name: "Laptop", price: 1000, stock: 5 }]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    order: {
      create: orderCreate,
    },
  }
  ;(prisma.$transaction as jest.Mock).mockImplementation((work: (t: unknown) => unknown) => work(tx))
  ;(prisma.order.findFirst as jest.Mock).mockResolvedValue({ id: "order-1", total: 2000, status: "pending" })
  paymentIntentsCreate.mockResolvedValue({ client_secret: "pi_secret_123" })
})

describe("checkout client <-> API contract", () => {
  it("the order request built by the client is accepted by POST /api/orders", async () => {
    const built = buildCreateOrderRequest(CART, FORM)

    const response = await createOrder(toNextRequest("/api/orders", built))

    expect(response.status).toBe(201)
    await expect(response.json()).resolves.toMatchObject({ id: "order-1" })
  })

  it("the intent request built by the client is accepted by POST /api/payment/create-intent", async () => {
    const response = await createIntent(
      toNextRequest("/api/payment/create-intent", buildCreateIntentRequest("order-1")),
    )

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ client_secret: "pi_secret_123" })
    expect(paymentIntentsCreate).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 200000, metadata: expect.objectContaining({ orderId: "order-1" }) }),
    )
  })

  it("runs the whole card flow: order first, then an intent for that order's id", async () => {
    const orderRes = await createOrder(toNextRequest("/api/orders", buildCreateOrderRequest(CART, FORM)))
    const order = (await orderRes.json()) as { id: string }

    const intentRes = await createIntent(
      toNextRequest("/api/payment/create-intent", buildCreateIntentRequest(order.id)),
    )

    expect(intentRes.status).toBe(200)
    expect(prisma.order.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "order-1", userId: USER.userId } }),
    )
  })

  it("sends only id and quantity per cart line, never client-side prices", () => {
    const { body } = buildCreateOrderRequest(CART, FORM)

    expect(JSON.parse(body).items).toEqual([{ id: "p1", quantity: 2 }])
    expect(JSON.parse(body)).not.toHaveProperty("total")
  })

  it("builder output always satisfies the shared schemas", () => {
    expect(createOrderSchema.safeParse(JSON.parse(buildCreateOrderRequest(CART, FORM).body)).success).toBe(true)
    expect(createIntentSchema.safeParse(JSON.parse(buildCreateIntentRequest("order-1").body)).success).toBe(true)
  })

  it("rejects the old { amount } body with a 400 that names orderId", async () => {
    const response = await createIntent(
      toNextRequest("/api/payment/create-intent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount: 2000 }),
      }),
    )

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({ error: expect.stringContaining("orderId") })
  })

  it("does not leak the user's password hash in the order response", async () => {
    await createOrder(toNextRequest("/api/orders", buildCreateOrderRequest(CART, FORM)))

    // The mock returns whatever it is given, so assert on what the route asked for.
    const [{ include }] = orderCreate.mock.calls[0]
    expect(include.user).toEqual({ select: { name: true, email: true } })
  })
})
