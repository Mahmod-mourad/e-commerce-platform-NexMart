import type { Product as DbProduct } from "@prisma/client"

import type { Product } from "@/types"

/** Decimal -> number for a product that is about to cross into a client component. */
export function toPlainProduct(product: DbProduct): Product {
  return { ...product, price: product.price.toNumber() }
}
