import { NextRequest } from "next/server"

jest.mock("@/lib/prisma", () => ({
  prisma: {
    order: { findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn() },
    product: { findMany: jest.fn(), updateMany: jest.fn() },
    $transaction: jest.fn(),
  },
}))
jest.mock("@/lib/auth", () => ({ getAuthUser: jest.fn() }))
jest.mock("@/lib/stripe", () => ({ getStripe: () => ({ paymentIntents: { create: jest.fn() } }) }))
const expireStaleOrders = jest.fn()
jest.mock("@/lib/order-expiry", () => ({
  expireStaleOrders: (...args: unknown[]) => expireStaleOrders(...args),
  expireStaleOrdersSafely: async (...args: unknown[]) => expireStaleOrders(...args),
}))

import { GET as listOrders, POST as createOrder } from "@/app/api/orders/route"
import { GET as getOrder } from "@/app/api/orders/[id]/route"
import { POST as createIntent } from "@/app/api/payment/create-intent/route"
import { POST as cron } from "@/app/api/cron/expire-orders/route"
import { prisma } from "@/lib/prisma"
import { getAuthUser } from "@/lib/auth"

const USER = { userId: "u1", email: "u@x.co", role: "user" }
const ADMIN = { userId: "a1", email: "a@x.co", role: "admin" }

beforeEach(() => {
  jest.clearAllMocks()
  expireStaleOrders.mockResolvedValue(0)
  ;(getAuthUser as jest.Mock).mockResolvedValue(USER)
})

describe("lazy expiry on read", () => {
  it("GET /api/orders expires the caller's stale orders before listing", async () => {
    const calls: string[] = []
    expireStaleOrders.mockImplementation(async () => void calls.push("expire"))
    ;(prisma.order.findMany as jest.Mock).mockImplementation(async () => (calls.push("list"), []))

    await listOrders(new NextRequest("http://localhost/api/orders"))

    expect(calls).toEqual(["expire", "list"])
    expect(expireStaleOrders).toHaveBeenCalledWith({ userId: "u1" })
  })

  it("GET /api/orders/[id] expires only the caller's orders, or any for an admin", async () => {
    ;(prisma.order.findFirst as jest.Mock).mockResolvedValue({ id: "o1" })
    const ctx = { params: Promise.resolve({ id: "o1" }) }

    await getOrder(new NextRequest("http://localhost/api/orders/o1"), ctx)
    expect(expireStaleOrders).toHaveBeenLastCalledWith(expect.objectContaining({ userId: "u1" }))

    ;(getAuthUser as jest.Mock).mockResolvedValue(ADMIN)
    await getOrder(new NextRequest("http://localhost/api/orders/o1"), ctx)
    expect(expireStaleOrders).toHaveBeenLastCalledWith(expect.objectContaining({ userId: undefined }))
  })

  it("POST /api/orders frees abandoned stock before it checks availability", async () => {
    const calls: string[] = []
    expireStaleOrders.mockImplementation(async () => void calls.push("expire"))
    ;(prisma.$transaction as jest.Mock).mockImplementation(async () => {
      calls.push("transaction")
      throw new Error("stop here")
    })
    const errors = jest.spyOn(console, "error").mockImplementation(() => {})

    await createOrder(
      new NextRequest("http://localhost/api/orders", {
        method: "POST",
        body: JSON.stringify({
          items: [{ id: "p1", quantity: 1 }],
          paymentMethod: "credit_card",
          shippingDetails: {
            fullName: "A", email: "a@b.co", address: "x", city: "x", state: "x", zipCode: "1", country: "x", phone: "1",
          },
        }),
      }),
    )

    expect(calls).toEqual(["expire", "transaction"])
    errors.mockRestore()
  })

  it("an expired order cannot be paid", async () => {
    ;(prisma.order.findFirst as jest.Mock).mockResolvedValue({ id: "o1", total: 10, status: "expired" })

    const response = await createIntent(
      new NextRequest("http://localhost/api/payment/create-intent", { method: "POST", body: JSON.stringify({ orderId: "o1" }) }),
    )

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({ error: expect.stringContaining("expired") })
  })
})

describe("POST /api/cron/expire-orders", () => {
  const call = (auth?: string) =>
    cron(new NextRequest("http://localhost/api/cron/expire-orders", { method: "POST", headers: auth ? { authorization: auth } : {} }))

  afterEach(() => {
    delete process.env.CRON_SECRET
  })

  it("is disabled (503) when no CRON_SECRET is configured, never open", async () => {
    expect((await call("Bearer anything")).status).toBe(503)
    expect(expireStaleOrders).not.toHaveBeenCalled()
  })

  it("rejects a missing or wrong secret", async () => {
    process.env.CRON_SECRET = "s3cret-value"

    expect((await call()).status).toBe(401)
    expect((await call("Bearer wrong")).status).toBe(401)
    expect(expireStaleOrders).not.toHaveBeenCalled()
  })

  it("runs the expiry and reports how many orders it released", async () => {
    process.env.CRON_SECRET = "s3cret-value"
    expireStaleOrders.mockResolvedValue(3)

    const response = await call("Bearer s3cret-value")

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ expired: 3 })
  })
})
