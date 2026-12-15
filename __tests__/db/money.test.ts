import { dbReachable, describeDb } from "@/test-support/db"
import { prisma } from "@/lib/prisma"
import { lineTotal, sumMoney } from "@/lib/money"

describeDb("money columns (real PostgreSQL)", (it) => {
  const tag = `money-${Date.now()}`
  const email = `${tag}@example.com`

  afterAll(async () => {
    if (await dbReachable()) {
      await prisma.order.deleteMany({ where: { user: { email } } })
      await prisma.product.deleteMany({ where: { category: tag } })
      await prisma.user.deleteMany({ where: { email } })
    }
    await prisma.$disconnect()
  })

  it("stores and returns cent amounts exactly, with no float residue", async () => {
    const product = await prisma.product.create({
      data: { name: "Tape", description: "d", price: 19.99, category: tag },
    })

    const reread = await prisma.product.findUniqueOrThrow({ where: { id: product.id } })

    expect(reread.price.toString()).toBe("19.99")
    expect(reread.price.mul(3).toString()).toBe("59.97")
  })

  it("rounds to two decimal places at the database", async () => {
    const product = await prisma.product.create({
      data: { name: "Odd", description: "d", price: "10.005", category: tag },
    })

    expect(product.price.toString()).toBe("10.01")
  })

  it("an order's stored total equals the Decimal sum of its stored lines", async () => {
    const user = await prisma.user.create({ data: { name: "M", email, password: "x" } })
    const cheap = await prisma.product.create({ data: { name: "Pen", description: "d", price: 0.1, category: tag } })
    const mid = await prisma.product.create({ data: { name: "Cap", description: "d", price: 0.2, category: tag } })

    const lines = [
      { productId: cheap.id, quantity: 1, price: cheap.price },
      { productId: mid.id, quantity: 1, price: mid.price },
    ]
    const total = sumMoney(lines.map((l) => lineTotal(l.price, l.quantity)))
    const order = await prisma.order.create({
      data: { userId: user.id, total, paymentMethod: "credit_card", shippingDetails: {}, items: { create: lines } },
      include: { items: true },
    })

    const [{ sum }] = await prisma.$queryRaw<{ sum: string }[]>`
      SELECT SUM("price" * "quantity")::text AS sum FROM "OrderItem" WHERE "orderId" = ${order.id}`

    expect(order.total.toString()).toBe("0.3")
    expect(sum).toBe("0.30")
  })

  it("serialises to JSON numbers so the API contract is unchanged", async () => {
    const product = await prisma.product.create({ data: { name: "J", description: "d", price: 5.5, category: tag } })

    expect(JSON.parse(JSON.stringify(product)).price).toBe(5.5)
  })
})
