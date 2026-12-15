import { Prisma } from "@prisma/client"

import { formatMoney, installDecimalJson, lineTotal, sumMoney, toCents } from "@/lib/money"

describe("money arithmetic", () => {
  it("shows why floats are not safe: 0.1 + 0.2", () => {
    expect(0.1 + 0.2).not.toBe(0.3)
    expect(sumMoney([0.1, 0.2]).toString()).toBe("0.3")
  })

  it("multiplies price by quantity without drift (1.1 x 3)", () => {
    expect(1.1 * 3).not.toBe(3.3)
    expect(lineTotal(1.1, 3).toString()).toBe("3.3")
  })

  it("sums a realistic basket exactly", () => {
    const total = sumMoney([lineTotal("1999.99", 2), lineTotal("0.10", 3), lineTotal("349.99", 1)])

    expect(total.toString()).toBe("4350.27")
  })

  it("accepts numbers, strings and Decimals interchangeably", () => {
    expect(sumMoney([1.1, "2.2", new Prisma.Decimal("3.3")]).toString()).toBe("6.6")
  })

  it("an empty basket totals zero", () => {
    expect(sumMoney([]).toString()).toBe("0")
  })
})

describe("toCents", () => {
  it.each([
    [0.1, 10],
    [19.99, 1999],
    [1999.99, 199999],
    [0.07, 7],
    [1.005, 101], // Decimal rounds half up; the float 1.005 * 100 would give 100.49999
    ["59.97", 5997],
  ])("%s -> %i cents, always an integer", (value, cents) => {
    expect(toCents(value)).toBe(cents)
    expect(Number.isInteger(toCents(value))).toBe(true)
  })

  it("avoids the float error Math.round(x * 100) is usually trusted to hide", () => {
    // 1.1 * 100 === 110.00000000000001 in floating point.
    expect(1.1 * 100).not.toBe(110)
    expect(toCents(1.1)).toBe(110)
  })
})

describe("formatMoney", () => {
  it("always shows two decimals", () => {
    expect(formatMoney(5)).toBe("5.00")
    expect(formatMoney(new Prisma.Decimal("59.970"))).toBe("59.97")
  })
})

describe("installDecimalJson", () => {
  it("keeps the API contract: Decimals serialise as JSON numbers, not strings", () => {
    installDecimalJson()

    expect(JSON.stringify({ price: new Prisma.Decimal("19.99") })).toBe('{"price":19.99}')
  })
})
