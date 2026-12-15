import type { Prisma, PrismaClient } from "@prisma/client"

import { prisma } from "@/lib/prisma"

/**
 * Stock is reserved (decremented) when an order is created. An online-payment
 * order whose customer walks away would hold that stock forever, so a card order
 * that is still `pending` after ORDER_EXPIRY_MINUTES (default 30) is expired and
 * its stock returned.
 *
 * Cash-on-delivery orders are exempt: they are pending by design until delivery.
 *
 * Everything here is idempotent. An order is "claimed" with a conditional update
 * (`status = pending` -> new status) and stock is returned only by the caller
 * whose update changed a row, so concurrent workers, a repeated cron run and the
 * lazy checks on read can all overlap safely.
 */
export const ORDER_EXPIRY_MS = (Number(process.env.ORDER_EXPIRY_MINUTES) || 30) * 60_000

type Db = PrismaClient | Prisma.TransactionClient

function inTransaction<T>(db: Db, work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return "$transaction" in db ? db.$transaction(work) : work(db)
}

/**
 * Moves a pending order to `finalStatus` and returns its reserved stock.
 * Returns false (changing nothing) if the order was not pending.
 */
export async function releaseOrder(
  db: Db,
  orderId: string,
  finalStatus: "expired" | "cancelled" | "payment_failed",
): Promise<boolean> {
  return inTransaction(db, async (tx) => {
    const claimed = await tx.order.updateMany({
      where: { id: orderId, status: "pending" },
      data: { status: finalStatus },
    })
    if (claimed.count === 0) return false

    const items = await tx.orderItem.findMany({ where: { orderId }, select: { productId: true, quantity: true } })
    for (const item of items) {
      await tx.product.update({
        where: { id: item.productId },
        data: { stock: { increment: item.quantity } },
      })
    }
    return true
  })
}

/**
 * Expires stale pending card orders. Safe to call from anywhere and as often as
 * you like: a scheduled job (see app/api/cron/expire-orders), or lazily before
 * reads, optionally limited to one user. Returns how many orders it expired.
 */
export async function expireStaleOrders(
  options: { now?: Date; userId?: string; limit?: number; db?: Db } = {},
): Promise<number> {
  const db = options.db ?? prisma
  const cutoff = new Date((options.now ?? new Date()).getTime() - ORDER_EXPIRY_MS)

  const stale = await db.order.findMany({
    where: {
      status: "pending",
      paymentMethod: "credit_card",
      createdAt: { lt: cutoff },
      ...(options.userId ? { userId: options.userId } : {}),
    },
    select: { id: true },
    take: options.limit ?? 100,
  })

  let expired = 0
  for (const { id } of stale) {
    if (await releaseOrder(db, id, "expired")) expired += 1
  }
  return expired
}

/**
 * A payment can succeed after its order expired (the customer paid just past the
 * deadline, or the webhook was delayed). The money is real, so try to take the
 * stock back: if every line is still available the order becomes `paid`;
 * otherwise it becomes `refund_required` for a human, never silently lost.
 */
export async function reviveExpiredOrder(
  tx: Prisma.TransactionClient,
  orderId: string,
): Promise<"paid" | "refund_required" | "noop"> {
  const claimed = await tx.order.updateMany({
    where: { id: orderId, status: "expired" },
    data: { status: "paid" },
  })
  if (claimed.count === 0) return "noop"

  const items = await tx.orderItem.findMany({ where: { orderId }, select: { productId: true, quantity: true } })
  const taken: typeof items = []

  for (const item of items) {
    const result = await tx.product.updateMany({
      where: { id: item.productId, stock: { gte: item.quantity } },
      data: { stock: { decrement: item.quantity } },
    })
    if (result.count === 0) {
      for (const undo of taken) {
        await tx.product.update({ where: { id: undo.productId }, data: { stock: { increment: undo.quantity } } })
      }
      await tx.order.update({ where: { id: orderId }, data: { status: "refund_required" } })
      return "refund_required"
    }
    taken.push(item)
  }

  return "paid"
}

/**
 * For lazy calls on request paths: housekeeping must never turn a successful
 * read or checkout into an error, so failures are logged and swallowed.
 */
export async function expireStaleOrdersSafely(
  options: Parameters<typeof expireStaleOrders>[0] = {},
): Promise<number> {
  try {
    return await expireStaleOrders(options)
  } catch (error) {
    console.error("Lazy order expiry failed:", error)
    return 0
  }
}
