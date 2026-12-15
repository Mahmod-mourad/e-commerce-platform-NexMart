import { z } from "zod"

/**
 * Request schemas for the API routes (orders and payment intents live in
 * lib/contracts.ts because the browser shares them).
 *
 * Every route that reads a request body or query string parses it with one of
 * these through `parseJson` / `parseWith` (lib/api/parse.ts), so bad input is a
 * 400 with a reason instead of a 500 or, worse, data that reaches the database.
 */

const text = (field: string, max: number) =>
  z
    .string({ required_error: `${field} is required`, invalid_type_error: `${field} must be text` })
    .trim()
    .min(1, `${field} is required`)
    .max(max, `${field} must be ${max} characters or fewer`)

export const emailSchema = z
  .string({ required_error: "email is required", invalid_type_error: "email must be text" })
  .trim()
  .toLowerCase()
  .min(1, "email is required")
  .max(254, "email must be 254 characters or fewer")
  .email("email is not a valid address")

// bcrypt only uses the first 72 bytes, so a longer password would be silently
// truncated; reject it instead of pretending the extra characters count.
export const MIN_PASSWORD_LENGTH = 8
export const MAX_PASSWORD_LENGTH = 72

export const newPasswordSchema = z
  .string({ required_error: "password is required", invalid_type_error: "password must be text" })
  .min(MIN_PASSWORD_LENGTH, `password must be at least ${MIN_PASSWORD_LENGTH} characters`)
  .max(MAX_PASSWORD_LENGTH, `password must be ${MAX_PASSWORD_LENGTH} characters or fewer`)

// Login does not apply the strength rules: accounts created before they existed
// must still be able to sign in.
const existingPasswordSchema = z
  .string({ required_error: "password is required", invalid_type_error: "password must be text" })
  .min(1, "password is required")
  .max(128, "password must be 128 characters or fewer")

export const registerSchema = z.object({
  name: text("name", 100).pipe(z.string().min(2, "name must be at least 2 characters")),
  email: emailSchema,
  password: newPasswordSchema,
})

export const loginSchema = z.object({
  email: emailSchema,
  password: existingPasswordSchema,
})

export const forgotPasswordSchema = z.object({ email: emailSchema })

export const resetPasswordSchema = z.object({
  token: text("token", 256),
  password: newPasswordSchema,
})

export const changePasswordSchema = z
  .object({
    currentPassword: existingPasswordSchema.refine((v) => v.length > 0, "currentPassword is required"),
    newPassword: newPasswordSchema,
  })
  .refine((v) => v.newPassword !== v.currentPassword, {
    path: ["newPassword"],
    message: "newPassword must be different from the current one",
  })

export const updateProfileSchema = z.object({
  name: text("name", 100).pipe(z.string().min(2, "name must be at least 2 characters")).optional(),
  email: emailSchema.optional(),
  currentPassword: z.string().max(128).optional(),
})

export const newsletterSchema = z.object({ email: emailSchema })

export const wishlistAddSchema = z.object({ productId: text("productId", 64) })

export const reviewSchema = z.object({
  productId: text("productId", 64),
  rating: z
    .number({ required_error: "rating is required", invalid_type_error: "rating must be a number" })
    .int("rating must be a whole number from 1 to 5")
    .min(1, "rating must be a whole number from 1 to 5")
    .max(5, "rating must be a whole number from 1 to 5"),
  comment: z
    .string({ invalid_type_error: "comment must be text" })
    .trim()
    .max(2000, "comment must be 2000 characters or fewer")
    .nullish(),
})

export const reviewsQuerySchema = z.object({ productId: text("productId", 64) })

const hasAtMostTwoDecimals = (value: number) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6

const productFields = {
  name: text("name", 200),
  description: text("description", 5000),
  price: z
    .number({ required_error: "price is required", invalid_type_error: "price must be a number" })
    .finite("price must be a number")
    .gt(0, "price must be greater than 0")
    .max(1_000_000, "price must be 1,000,000 or less")
    .refine(hasAtMostTwoDecimals, "price can have at most 2 decimal places"),
  category: text("category", 100),
  images: z.array(text("image", 2000), { invalid_type_error: "images must be a list" }).max(10, "at most 10 images"),
  brand: z.string().trim().max(100, "brand must be 100 characters or fewer").nullish(),
  model: z.string().trim().max(100, "model must be 100 characters or fewer").nullish(),
  stock: z
    .number({ required_error: "stock is required", invalid_type_error: "stock must be a number" })
    .int("stock must be a whole number")
    .min(0, "stock cannot be negative")
    .max(1_000_000, "stock must be 1,000,000 or less"),
  featured: z.boolean({ invalid_type_error: "featured must be true or false" }),
}

export const createProductSchema = z.object({
  ...productFields,
  images: productFields.images.default([]),
  stock: productFields.stock.default(0),
  featured: productFields.featured.default(false),
})

// PUT updates only the fields it is given, which is how the handler already
// behaved (Prisma ignores undefined); an empty update is an error.
export const updateProductSchema = z
  .object(productFields)
  .partial()
  .refine((value) => Object.values(value).some((v) => v !== undefined), "nothing to update")

/**
 * Parses a ?page= / ?limit= value. `Number.parseInt("abc")` gave NaN, and a zero
 * or negative limit gave a negative `skip` and `pages: Infinity`, so anything
 * that is not a whole number >= 1 is rejected. With `clampTo`, a value above the
 * ceiling is lowered to it (the old behaviour for limit) instead of rejected.
 */
const positiveInt = (field: string, fallback: number, ceiling: number, clampTo = false) =>
  z
    .string()
    .nullish()
    .transform((raw) => (raw === null || raw === undefined || raw === "" ? String(fallback) : raw))
    .pipe(
      z
        .string()
        .regex(/^\d+$/, `${field} must be a positive whole number`)
        .transform(Number)
        .pipe(z.number().int().min(1, `${field} must be at least 1`).max(Number.MAX_SAFE_INTEGER)),
    )
    .transform((value, ctx) => {
      if (value <= ceiling) return value
      if (clampTo) return ceiling
      ctx.addIssue({ code: "custom", message: `${field} must be ${ceiling} or less` })
      return z.NEVER
    })

export const listProductsQuerySchema = z.object({
  page: positiveInt("page", 1, 10_000),
  limit: positiveInt("limit", 10, 100, true),
  category: z.string().trim().max(100).nullish(),
  query: z.string().trim().max(200).nullish(),
  featured: z.string().nullish(),
})
