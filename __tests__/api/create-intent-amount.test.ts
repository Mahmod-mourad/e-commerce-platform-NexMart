import { NextRequest } from "next/server"
import { Prisma } from "@prisma/client"

jest.mock("@/lib/prisma", () => ({ prisma: { order: { findFirst: jest.fn() } } }))
jest.mock("@/lib/auth", () => ({ getAuthUser: jest.fn().mockResolvedValue({ userId: "u1", email: "a@b.co", role: "user" }) }))
const create = jest.fn().mockResolvedValue({ client_secret: "s" })
jest.mock("@/lib/stripe", () => ({ getStripe: () => ({ paymentIntents: { create } }) }))

import { POST } from "@/app/api/payment/create-intent/route"
import { prisma } from "@/lib/prisma"

const call = () =>
  POST(new NextRequest("http://localhost/api/payment/create-intent", { method: "POST", body: JSON.stringify({ orderId: "o1" }) }))

describe("payment intent amount", () => {
  it.each([
    ["0.30", 30],
    ["59.97", 5997],
    ["1999.99", 199999],
    ["4350.27", 435027],
  ])("charges %s as exactly %i cents", async (total, cents) => {
    ;(prisma.order.findFirst as jest.Mock).mockResolvedValue({ id: "o1", status: "pending", total: new Prisma.Decimal(total) })

    await call()

    expect(create).toHaveBeenLastCalledWith(expect.objectContaining({ amount: cents, currency: "usd" }))
  })
})
