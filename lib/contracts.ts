import { z } from "zod"

/**
 * Request contracts shared by the browser and the API routes.
 *
 * Both sides import these: the route parses the body with the schema, the client
 * builds its request from the inferred type. A field renamed on one side is then
 * a compile error or a failing contract test, not a 400 that only shows up when a
 * customer tries to pay.
 */

export const MAX_QUANTITY_PER_ITEM = 99
export const MAX_ITEMS_PER_ORDER = 50

export const PAYMENT_METHODS = ["credit_card", "cash_on_delivery"] as const
export type PaymentMethod = (typeof PAYMENT_METHODS)[number]

const requiredText = (field: string, max: number) =>
  z
    .string({ required_error: `${field} is required`, invalid_type_error: `${field} must be text` })
    .trim()
    .min(1, `${field} is required`)
    .max(max, `${field} must be ${max} characters or fewer`)

export const cartItemSchema = z.object({
  id: requiredText("item id", 64),
  quantity: z
    .number({ required_error: "quantity is required", invalid_type_error: "quantity must be a number" })
    .int("quantity must be a whole number")
    .min(1, "quantity must be at least 1")
    .max(MAX_QUANTITY_PER_ITEM, `quantity cannot exceed ${MAX_QUANTITY_PER_ITEM}`),
})

export const shippingDetailsSchema = z.object({
  fullName: requiredText("fullName", 100),
  email: requiredText("email", 200),
  address: requiredText("address", 200),
  city: requiredText("city", 100),
  state: requiredText("state", 100),
  zipCode: requiredText("zipCode", 20),
  country: requiredText("country", 100),
  phone: requiredText("phone", 30),
  // Optional: the checkout form offers a delivery note.
  notes: z
    .string()
    .trim()
    .max(500)
    .optional()
    .transform((value) => (value ? value : undefined)),
})

export const createOrderSchema = z.object({
  items: z
    .array(cartItemSchema, { required_error: "items is required", invalid_type_error: "items must be an array" })
    .min(1, "items must be a non-empty array")
    .max(MAX_ITEMS_PER_ORDER, `an order cannot contain more than ${MAX_ITEMS_PER_ORDER} line items`)
    .refine((items) => new Set(items.map((item) => item.id)).size === items.length, {
      message: "an item appears more than once",
    }),
  shippingDetails: shippingDetailsSchema,
  paymentMethod: z.enum(PAYMENT_METHODS, {
    errorMap: () => ({ message: `paymentMethod must be one of: ${PAYMENT_METHODS.join(", ")}` }),
  }),
})
export type CreateOrderRequest = z.infer<typeof createOrderSchema>
export type ShippingDetails = z.infer<typeof shippingDetailsSchema>

export const createIntentSchema = z.object({
  orderId: requiredText("orderId", 64),
})
export type CreateIntentRequest = z.infer<typeof createIntentSchema>
