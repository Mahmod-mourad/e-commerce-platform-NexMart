import { Prisma } from "@prisma/client"

import { prisma } from "@/lib/prisma"
import { sendOrderConfirmation } from "@/lib/email"
import { NotFoundError } from "@/lib/errors"
import { ValidationError } from "@/lib/validation"
import type { JWTPayload } from "@/lib/auth"
import type { CartItemInput, PaymentMethod, ShippingDetails } from "@/lib/validation"

export interface PlaceOrderInput {
  items: CartItemInput[]
  shippingDetails: ShippingDetails
  paymentMethod: PaymentMethod
}

/**
 * Creates an order for a user: validates stock, reserves it and writes the order
 * in one transaction, then sends the confirmation email.
 */
export async function placeOrder(userId: string, input: PlaceOrderInput) {
  const { items, shippingDetails, paymentMethod } = input

  // Everything below is one transaction. Reserving stock and creating the order
  // have to succeed or fail together — otherwise a failure part way through
  // leaves stock decremented against an order that does not exist.
  const order = await prisma.$transaction(async (tx) => {
    const products = await tx.product.findMany({
      where: { id: { in: items.map((item) => item.id) } },
      select: { id: true, name: true, price: true, stock: true },
    })

    const byId = new Map(products.map((product) => [product.id, product]))

    const lines = items.map((item) => {
      const product = byId.get(item.id)
      if (!product) {
        throw new ValidationError(`Product not found: ${item.id}`)
      }
      if (product.stock < item.quantity) {
        throw new ValidationError(
          `Not enough stock for ${product.name}: ${product.stock} left, ${item.quantity} requested`,
        )
      }
      // The price comes from the database row, never from the request, so a
      // tampered cart cannot set what the customer is charged.
      return { productId: product.id, quantity: item.quantity, price: product.price }
    })

    // Conditional decrements. `stock: { gte: quantity }` in the where clause means
    // two orders racing for the last unit cannot both succeed — the second one
    // matches no rows and throws, rolling the transaction back.
    for (const line of lines) {
      const updated = await tx.product.updateMany({
        where: { id: line.productId, stock: { gte: line.quantity } },
        data: { stock: { decrement: line.quantity } },
      })

      if (updated.count === 0) {
        throw new ValidationError(`Not enough stock for ${byId.get(line.productId)?.name ?? line.productId}`)
      }
    }

    const total = lines.reduce((sum, line) => sum + line.price * line.quantity, 0)

    return tx.order.create({
      data: {
        userId,
        total: Number(total.toFixed(2)),
        status: "pending",
        paymentMethod,
        shippingDetails: shippingDetails as unknown as Prisma.InputJsonValue,
        items: { create: lines },
      },
      include: {
        items: { include: { product: true } },
        // Only what the confirmation email needs; `user: true` leaked the hash.
        user: { select: { name: true, email: true } },
      },
    })
  })

  // The order exists at this point. A mail server being down is not a reason to
  // tell the customer their order failed, so this is logged rather than thrown.
  try {
    await sendOrderConfirmation({ ...order, shippingDetails })
  } catch (emailError) {
    console.error(`Order ${order.id} created but the confirmation email failed:`, emailError)
  }

  return order
}

export function listOrdersForUser(userId: string) {
  return prisma.order.findMany({
    where: { userId },
    include: { items: { include: { product: true } } },
    orderBy: { createdAt: "desc" },
  })
}

/**
 * One order. Scoped by userId as well as id — admins get everything, everyone
 * else gets their own — and a miss is a 404 rather than 403, so the response
 * never confirms that someone else's order id is real.
 */
export async function getOrderForUser(viewer: JWTPayload, id: string) {
  const order = await prisma.order.findFirst({
    where: viewer.role === "admin" ? { id } : { id, userId: viewer.userId },
    include: {
      items: { include: { product: true } },
      user: { select: { id: true, name: true, email: true } },
    },
  })

  if (!order) throw new NotFoundError("Order not found")
  return order
}
