import { Prisma } from "@prisma/client"

/**
 * Money is stored as DECIMAL(12,2) and computed with Prisma.Decimal (decimal.js),
 * never with JavaScript numbers. `0.1 + 0.2` is 0.30000000000000004 and
 * `19.99 * 3` is 59.970000000000006; summed over a cart those errors reach the
 * order total and the amount sent to Stripe.
 */
export type MoneyInput = Prisma.Decimal | number | string

export function toDecimal(value: MoneyInput): Prisma.Decimal {
  return new Prisma.Decimal(value)
}

export function lineTotal(price: MoneyInput, quantity: number): Prisma.Decimal {
  return toDecimal(price).mul(quantity)
}

export function sumMoney(values: MoneyInput[]): Prisma.Decimal {
  return values.reduce<Prisma.Decimal>((sum, value) => sum.add(toDecimal(value)), new Prisma.Decimal(0))
}

/** Smallest currency unit (Stripe amounts), rounded half up, always an integer. */
export function toCents(value: MoneyInput): number {
  return toDecimal(value).mul(100).toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP).toNumber()
}

/** "59.97" - for emails and display. */
export function formatMoney(value: MoneyInput): string {
  return toDecimal(value).toFixed(2)
}

/**
 * Prisma.Decimal serialises to a JSON string by default, which would turn every
 * `price` in the API from 19.99 into "19.99" and break the client. Amounts here
 * are at most 10 integer digits with two decimals, which a double represents
 * without visible error, so they are emitted as numbers to keep the contract.
 * Computation stays in Decimal; only the JSON edge uses a number.
 */
export function installDecimalJson(): void {
  Prisma.Decimal.prototype.toJSON = function toJSON(this: Prisma.Decimal) {
    return this.toNumber() as unknown as string
  }
}
