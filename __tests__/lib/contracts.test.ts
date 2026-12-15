import { ValidationError } from "@/lib/validation"
import { parseWith } from "@/lib/api/parse"
import { cartItemSchema, createOrderSchema, shippingDetailsSchema, createIntentSchema } from "@/lib/contracts"

const SHIPPING = {
  fullName: "Nour Hassan",
  email: "nour@example.com",
  address: "12 Nile St",
  city: "Cairo",
  state: "Cairo",
  zipCode: "11511",
  country: "Egypt",
  phone: "+201234567890",
}

const order = (overrides: Record<string, unknown> = {}) => ({
  items: [{ id: "p1", quantity: 2 }],
  shippingDetails: SHIPPING,
  paymentMethod: "credit_card",
  ...overrides,
})

describe("createOrderSchema: cart items", () => {
  it("accepts a well-formed order and strips client-supplied extras", () => {
    const parsed = parseWith(createOrderSchema, order({ total: 1, prices: { p1: 1 } }))
    expect(parsed).toEqual({ items: [{ id: "p1", quantity: 2 }], shippingDetails: SHIPPING, paymentMethod: "credit_card" })
  })

  it.each([
    ["negative quantity", -5, /at least 1/],
    ["zero quantity", 0, /at least 1/],
    ["fractional quantity", 1.5, /whole number/],
    ["string quantity", "2", /must be a number/],
    ["oversized quantity", 100, /cannot exceed 99/],
  ])("rejects %s", (_name, quantity, message) => {
    // A negative quantity used to flow into price * quantity and reduce the bill.
    expect(() => parseWith(cartItemSchema, { id: "p1", quantity })).toThrow(message)
  })

  it("rejects an empty or missing cart", () => {
    expect(() => parseWith(createOrderSchema, order({ items: [] }))).toThrow(/non-empty/)
    expect(() => parseWith(createOrderSchema, order({ items: undefined }))).toThrow(/items is required/)
  })

  it("rejects the same product twice (two lines would decrement stock against one check)", () => {
    const items = [{ id: "p1", quantity: 1 }, { id: "p1", quantity: 1 }]
    expect(() => parseWith(createOrderSchema, order({ items }))).toThrow(/more than once/)
  })

  it("caps the number of line items", () => {
    const items = Array.from({ length: 51 }, (_, i) => ({ id: `p${i}`, quantity: 1 }))
    expect(() => parseWith(createOrderSchema, order({ items }))).toThrow(/more than 50/)
  })

  it("reports problems as ValidationError so routes answer 400", () => {
    expect(() => parseWith(createOrderSchema, "nope")).toThrow(ValidationError)
  })
})

describe("shippingDetailsSchema", () => {
  it("trims whitespace", () => {
    expect(parseWith(shippingDetailsSchema, { ...SHIPPING, city: "  Cairo  " }).city).toBe("Cairo")
  })

  it("keeps an optional delivery note and drops an empty one", () => {
    expect(parseWith(shippingDetailsSchema, { ...SHIPPING, notes: " leave at door " }).notes).toBe("leave at door")
    expect(parseWith(shippingDetailsSchema, { ...SHIPPING, notes: "  " })).not.toHaveProperty("notes", expect.anything())
  })

  it("rejects a missing, blank or over-long field", () => {
    const { city: _city, ...incomplete } = SHIPPING
    expect(() => parseWith(shippingDetailsSchema, incomplete)).toThrow(/city/)
    expect(() => parseWith(shippingDetailsSchema, { ...SHIPPING, address: "   " })).toThrow(/address is required/)
    expect(() => parseWith(shippingDetailsSchema, { ...SHIPPING, city: "x".repeat(101) })).toThrow(/100 characters/)
  })
})

describe("payment method and intent request", () => {
  it("rejects an unsupported payment method", () => {
    expect(() => parseWith(createOrderSchema, order({ paymentMethod: "bitcoin" }))).toThrow(/paymentMethod must be one of/)
  })

  it("requires an orderId for an intent", () => {
    expect(() => parseWith(createIntentSchema, { amount: 20 })).toThrow(/orderId/)
    expect(parseWith(createIntentSchema, { orderId: "o1" })).toEqual({ orderId: "o1" })
  })
})
