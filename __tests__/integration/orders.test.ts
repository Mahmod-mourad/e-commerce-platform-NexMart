/**
 * Route handlers run against a real PostgreSQL: real Prisma, real transactions,
 * real JWT cookies. Only outbound email is stubbed.
 */
import { dbReachable, describeDb } from "@/test-support/db"
import { makeRun, request, SHIPPING } from "@/test-support/fixtures"
import { prisma } from "@/lib/prisma"

jest.mock("@/lib/email", () => ({ sendOrderConfirmation: jest.fn().mockResolvedValue(undefined) }))

import { POST as createOrder, GET as listOrders } from "@/app/api/orders/route"
import { GET as getOrder } from "@/app/api/orders/[id]/route"
import { POST as createIntent } from "@/app/api/payment/create-intent/route"

const orderBody = (productId: string, quantity = 1) => ({
  items: [{ id: productId, quantity }],
  shippingDetails: SHIPPING,
  paymentMethod: "cash_on_delivery",
})

describeDb("orders against a real database", (it) => {
  const run = makeRun("orders")

  afterAll(async () => {
    if (await dbReachable()) await run.cleanup()
    await prisma.$disconnect()
  })

  describe("stock reservation under concurrency", () => {
    it("lets exactly one of several simultaneous buyers take the last unit", async () => {
      const product = await run.createProduct(1)
      const buyers = await Promise.all(Array.from({ length: 6 }, () => run.createUser()))

      const responses = await Promise.all(
        buyers.map(({ token }) => createOrder(request("/api/orders", { token, body: orderBody(product.id) }))),
      )

      const statuses = responses.map((r) => r.status).sort()
      expect(statuses.filter((s) => s === 201)).toHaveLength(1)
      expect(statuses.filter((s) => s === 400)).toHaveLength(5)
      expect((await prisma.product.findUniqueOrThrow({ where: { id: product.id } })).stock).toBe(0)
      expect(await prisma.orderItem.count({ where: { productId: product.id } })).toBe(1)
    })

    it("never oversells when many buyers each want several units", async () => {
      const product = await run.createProduct(7)
      const buyers = await Promise.all(Array.from({ length: 6 }, () => run.createUser()))

      const responses = await Promise.all(
        buyers.map(({ token }) => createOrder(request("/api/orders", { token, body: orderBody(product.id, 2) }))),
      )

      const accepted = responses.filter((r) => r.status === 201).length
      const stock = (await prisma.product.findUniqueOrThrow({ where: { id: product.id } })).stock
      // 7 units, 2 per order: at most 3 orders fit, and the books must balance.
      expect(accepted).toBe(3)
      expect(stock).toBe(7 - accepted * 2)
      expect(stock).toBeGreaterThanOrEqual(0)
    })

    it("rolls back the reservation when a later line fails", async () => {
      const plenty = await run.createProduct(5)
      const scarce = await run.createProduct(1)
      const { token } = await run.createUser()

      const response = await createOrder(
        request("/api/orders", {
          token,
          body: {
            items: [
              { id: plenty.id, quantity: 2 },
              { id: scarce.id, quantity: 3 },
            ],
            shippingDetails: SHIPPING,
            paymentMethod: "cash_on_delivery",
          },
        }),
      )

      expect(response.status).toBe(400)
      expect((await prisma.product.findUniqueOrThrow({ where: { id: plenty.id } })).stock).toBe(5)
    })
  })

  describe("order ownership (IDOR)", () => {
    it("shows an order to its owner and an admin, and as 404 to anyone else", async () => {
      const product = await run.createProduct(5)
      const owner = await run.createUser()
      const stranger = await run.createUser()
      const admin = await run.createUser("admin")
      const created = await createOrder(request("/api/orders", { token: owner.token, body: orderBody(product.id) }))
      const { id } = (await created.json()) as { id: string }
      const ctx = { params: Promise.resolve({ id }) }

      expect((await getOrder(request(`/api/orders/${id}`, { token: owner.token }), ctx)).status).toBe(200)
      expect((await getOrder(request(`/api/orders/${id}`, { token: admin.token }), ctx)).status).toBe(200)
      // 404, not 403: the response must not confirm that the id exists.
      expect((await getOrder(request(`/api/orders/${id}`, { token: stranger.token }), ctx)).status).toBe(404)
      expect((await getOrder(request(`/api/orders/${id}`), ctx)).status).toBe(401)
    })

    it("lists only the caller's own orders and refuses a foreign userId filter", async () => {
      const product = await run.createProduct(5)
      const a = await run.createUser()
      const b = await run.createUser()
      await createOrder(request("/api/orders", { token: a.token, body: orderBody(product.id) }))
      await createOrder(request("/api/orders", { token: b.token, body: orderBody(product.id) }))

      const mine = (await (await listOrders(request("/api/orders", { token: a.token }))).json()) as { userId: string }[]
      const spoofed = await listOrders(request(`/api/orders?userId=${b.user.id}`, { token: a.token }))

      expect(mine).toHaveLength(1)
      expect(mine[0].userId).toBe(a.user.id)
      expect(spoofed.status).toBe(403)
    })

    it("does not let a user start a payment for someone else's order", async () => {
      const product = await run.createProduct(5)
      const owner = await run.createUser()
      const stranger = await run.createUser()
      const created = await createOrder(request("/api/orders", { token: owner.token, body: orderBody(product.id) }))
      const { id } = (await created.json()) as { id: string }

      const response = await createIntent(
        request("/api/payment/create-intent", { token: stranger.token, body: { orderId: id } }),
      )

      expect(response.status).toBe(404)
    })

    it("does not return the buyer's password hash when an order is created", async () => {
      const product = await run.createProduct(5)
      const { token } = await run.createUser()

      const response = await createOrder(request("/api/orders", { token, body: orderBody(product.id) }))

      expect(JSON.stringify(await response.json())).not.toMatch(/password/i)
    })
  })
})
