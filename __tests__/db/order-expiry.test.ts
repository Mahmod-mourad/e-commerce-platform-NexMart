import { dbReachable, describeDb } from "@/test-support/db"
import { prisma } from "@/lib/prisma"
import { expireStaleOrders, ORDER_EXPIRY_MS, releaseOrder, reviveExpiredOrder } from "@/lib/order-expiry"

describeDb("order expiry (real PostgreSQL)", (it) => {
  const tag = `expiry-${Date.now()}`
  const email = `${tag}@example.com`
  let userId = ""
  let productId = ""

  const STOCK = 10
  const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000)

  /** An order that has reserved `quantity` units, as POST /api/orders leaves it. */
  async function reservedOrder(opts: { quantity?: number; method?: string; status?: string; ageMinutes: number }) {
    const quantity = opts.quantity ?? 2
    await prisma.product.update({ where: { id: productId }, data: { stock: { decrement: quantity } } })
    return prisma.order.create({
      data: {
        userId,
        total: 20 * quantity,
        status: opts.status ?? "pending",
        paymentMethod: opts.method ?? "credit_card",
        shippingDetails: {},
        createdAt: minutesAgo(opts.ageMinutes),
        items: { create: [{ productId, quantity, price: 20 }] },
      },
    })
  }

  const stock = async () => (await prisma.product.findUniqueOrThrow({ where: { id: productId } })).stock
  const statusOf = async (id: string) => (await prisma.order.findUniqueOrThrow({ where: { id } })).status

  beforeAll(async () => {
    if (!(await dbReachable())) return
    userId = (await prisma.user.create({ data: { name: "E", email, password: "x" } })).id
  })

  beforeEach(async () => {
    if (!(await dbReachable())) return
    await prisma.order.deleteMany({ where: { userId } })
    await prisma.product.deleteMany({ where: { category: tag } })
    productId = (
      await prisma.product.create({ data: { name: "Widget", description: "d", price: 20, category: tag, stock: STOCK } })
    ).id
  })

  afterAll(async () => {
    if (await dbReachable()) {
      await prisma.order.deleteMany({ where: { userId } })
      await prisma.product.deleteMany({ where: { category: tag } })
      await prisma.user.deleteMany({ where: { email } })
    }
    await prisma.$disconnect()
  })

  it("defaults to a 30 minute hold", () => {
    expect(ORDER_EXPIRY_MS).toBe(30 * 60_000)
  })

  it("expires a stale card order and gives its stock back", async () => {
    const order = await reservedOrder({ ageMinutes: 45 })
    expect(await stock()).toBe(STOCK - 2)

    const count = await expireStaleOrders()

    expect(count).toBe(1)
    expect(await statusOf(order.id)).toBe("expired")
    expect(await stock()).toBe(STOCK)
  })

  it("leaves an order that is still inside the hold window alone", async () => {
    const order = await reservedOrder({ ageMinutes: 5 })

    expect(await expireStaleOrders()).toBe(0)
    expect(await statusOf(order.id)).toBe("pending")
    expect(await stock()).toBe(STOCK - 2)
  })

  it("never expires cash-on-delivery orders, which are meant to stay pending until delivery", async () => {
    const order = await reservedOrder({ ageMinutes: 600, method: "cash_on_delivery" })

    expect(await expireStaleOrders()).toBe(0)
    expect(await statusOf(order.id)).toBe("pending")
  })

  it("never touches orders that are already paid", async () => {
    const order = await reservedOrder({ ageMinutes: 600, status: "paid" })

    await expireStaleOrders()

    expect(await statusOf(order.id)).toBe("paid")
    expect(await stock()).toBe(STOCK - 2)
  })

  it("is idempotent: running it again returns nothing a second time", async () => {
    await reservedOrder({ ageMinutes: 45 })

    expect(await expireStaleOrders()).toBe(1)
    expect(await expireStaleOrders()).toBe(0)
    expect(await expireStaleOrders()).toBe(0)
    expect(await stock()).toBe(STOCK)
  })

  it("releases stock exactly once when several workers race over the same order", async () => {
    await reservedOrder({ ageMinutes: 45, quantity: 3 })

    const counts = await Promise.all(Array.from({ length: 6 }, () => expireStaleOrders()))

    expect(counts.reduce((a, b) => a + b, 0)).toBe(1)
    expect(await stock()).toBe(STOCK)
  })

  it("can be limited to one user (lazy expiry on read)", async () => {
    await reservedOrder({ ageMinutes: 45 })
    const other = await prisma.user.create({ data: { name: "O", email: `o-${email}`, password: "x" } })

    try {
      expect(await expireStaleOrders({ userId: other.id })).toBe(0)
      expect(await expireStaleOrders({ userId })).toBe(1)
    } finally {
      await prisma.user.delete({ where: { id: other.id } })
    }
  })

  it("releaseOrder only acts on a pending order", async () => {
    const order = await reservedOrder({ ageMinutes: 1, status: "paid" })

    expect(await releaseOrder(prisma, order.id, "cancelled")).toBe(false)
    expect(await statusOf(order.id)).toBe("paid")
    expect(await stock()).toBe(STOCK - 2)
  })

  it("a payment that arrives after expiry takes the stock back and settles the order", async () => {
    const order = await reservedOrder({ ageMinutes: 45 })
    await expireStaleOrders()
    expect(await stock()).toBe(STOCK)

    const outcome = await prisma.$transaction((tx) => reviveExpiredOrder(tx, order.id))

    expect(outcome).toBe("paid")
    expect(await statusOf(order.id)).toBe("paid")
    expect(await stock()).toBe(STOCK - 2)
  })

  it("a late payment for stock that has since sold out is flagged for refund and changes no stock", async () => {
    const order = await reservedOrder({ ageMinutes: 45 })
    await expireStaleOrders()
    await prisma.product.update({ where: { id: productId }, data: { stock: 1 } }) // someone else bought it

    const outcome = await prisma.$transaction((tx) => reviveExpiredOrder(tx, order.id))

    expect(outcome).toBe("refund_required")
    expect(await statusOf(order.id)).toBe("refund_required")
    expect(await stock()).toBe(1)
  })

  it("reviving does nothing for an order that is not expired", async () => {
    const order = await reservedOrder({ ageMinutes: 1 })

    expect(await prisma.$transaction((tx) => reviveExpiredOrder(tx, order.id))).toBe("noop")
    expect(await statusOf(order.id)).toBe("pending")
  })
})
