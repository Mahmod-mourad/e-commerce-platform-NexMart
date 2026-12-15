/**
 * Every route that reads a request body (or paging query) must answer bad input
 * with a 400 and a reason, and must not touch the database when it does.
 */
import { NextRequest } from "next/server"

jest.mock("@/lib/prisma", () => {
  const model = () => ({
    findUnique: jest.fn(),
    findFirst: jest.fn(),
    findMany: jest.fn().mockResolvedValue([]),
    create: jest.fn(),
    update: jest.fn(),
    upsert: jest.fn(),
    delete: jest.fn(),
    deleteMany: jest.fn(),
    count: jest.fn().mockResolvedValue(0),
  })
  return {
    prisma: {
      user: model(),
      product: model(),
      review: model(),
      orderItem: model(),
      wishlist: model(),
      passwordResetToken: model(),
      newsletterSubscriber: model(),
      $transaction: jest.fn(),
    },
  }
})
jest.mock("@/lib/auth", () => ({
  getAuthUser: jest.fn(),
  signToken: jest.fn().mockResolvedValue("t"),
  setAuthCookie: jest.fn(),
}))
jest.mock("@/lib/email", () => ({ sendPasswordResetEmail: jest.fn() }))
jest.mock("bcryptjs", () => ({ hash: jest.fn().mockResolvedValue("h"), compare: jest.fn() }))

import { POST as register } from "@/app/api/auth/register/route"
import { POST as login } from "@/app/api/auth/login/route"
import { POST as forgot } from "@/app/api/auth/forgot-password/route"
import { POST as reset } from "@/app/api/auth/reset-password/route"
import { POST as changePassword } from "@/app/api/auth/change-password/route"
import { PATCH as patchMe } from "@/app/api/auth/me/route"
import { POST as newsletter } from "@/app/api/newsletter/route"
import { POST as postReview, GET as getReviews } from "@/app/api/reviews/route"
import { POST as postProduct, GET as getProducts } from "@/app/api/products/route"
import { PUT as putProduct } from "@/app/api/products/[id]/route"
import { POST as postWishlist } from "@/app/api/wishlist/route"
import { prisma } from "@/lib/prisma"
import { getAuthUser } from "@/lib/auth"

const ADMIN = { userId: "a1", email: "admin@example.com", role: "admin" }
const USER = { userId: "u1", email: "u@example.com", role: "user" }

const post = (path: string, body: unknown, method = "POST") =>
  new NextRequest(`http://localhost${path}`, {
    method,
    body: typeof body === "string" ? body : JSON.stringify(body),
  })

const validProduct = {
  name: "Laptop",
  description: "A laptop",
  price: 999.99,
  category: "computers",
  images: ["/placeholder.svg"],
  stock: 3,
  featured: false,
}

type Case = [name: string, call: () => Promise<Response>, expected: RegExp]

const cases: Case[] = [
  // --- register
  ["register: malformed JSON", () => register(post("/api/auth/register", "{nope")), /valid JSON/],
  ["register: bad email", () => register(post("/api/auth/register", { name: "Nour", email: "not-an-email", password: "password123" })), /email/],
  ["register: short password", () => register(post("/api/auth/register", { name: "Nour", email: "a@b.co", password: "short" })), /at least 8/],
  ["register: password over bcrypt's 72 limit", () => register(post("/api/auth/register", { name: "Nour", email: "a@b.co", password: "x".repeat(73) })), /72/],
  ["register: missing name", () => register(post("/api/auth/register", { email: "a@b.co", password: "password123" })), /name/],
  ["register: non-string email", () => register(post("/api/auth/register", { name: "Nour", email: { $ne: 1 }, password: "password123" })), /email/],
  // --- login
  ["login: missing password", () => login(post("/api/auth/login", { email: "a@b.co" })), /password/],
  ["login: bad email", () => login(post("/api/auth/login", { email: "nope", password: "x" })), /email/],
  // --- forgot / reset
  ["forgot: bad email", () => forgot(post("/api/auth/forgot-password", { email: "nope" })), /email/],
  ["reset: missing token", () => reset(post("/api/auth/reset-password", { password: "password123" })), /token/],
  ["reset: short password", () => reset(post("/api/auth/reset-password", { token: "abc", password: "short" })), /at least 8/],
  // --- change password / profile (authenticated)
  ["change-password: short new password", () => changePassword(post("/api/auth/change-password", { currentPassword: "old-password", newPassword: "short" })), /at least 8/],
  ["change-password: same as current", () => changePassword(post("/api/auth/change-password", { currentPassword: "password123", newPassword: "password123" })), /different/],
  ["me PATCH: bad email", () => patchMe(post("/api/auth/me", { email: "nope" }, "PATCH")), /email/],
  ["me PATCH: one-letter name", () => patchMe(post("/api/auth/me", { name: "A" }, "PATCH")), /at least 2/],
  // --- newsletter
  ["newsletter: bad email", () => newsletter(post("/api/newsletter", { email: "nope" })), /email/],
  // --- reviews
  ["reviews POST: rating 6", () => postReview(post("/api/reviews", { productId: "p1", rating: 6 })), /1 to 5/],
  ["reviews POST: fractional rating", () => postReview(post("/api/reviews", { productId: "p1", rating: 3.5 })), /1 to 5/],
  ["reviews POST: missing productId", () => postReview(post("/api/reviews", { rating: 5 })), /productId/],
  ["reviews POST: huge comment", () => postReview(post("/api/reviews", { productId: "p1", rating: 5, comment: "x".repeat(2001) })), /2000/],
  ["reviews GET: missing productId", () => getReviews(new NextRequest("http://localhost/api/reviews")), /productId/],
  // --- wishlist
  ["wishlist POST: missing productId", () => postWishlist(post("/api/wishlist", {})), /productId/],
  // --- products POST (admin)
  ["products POST: zero price", () => postProduct(post("/api/products", { ...validProduct, price: 0 })), /greater than 0/],
  ["products POST: negative price", () => postProduct(post("/api/products", { ...validProduct, price: -5 })), /greater than 0/],
  ["products POST: string price", () => postProduct(post("/api/products", { ...validProduct, price: "10" })), /must be a number/],
  ["products POST: sub-cent price", () => postProduct(post("/api/products", { ...validProduct, price: 1.005 })), /2 decimal/],
  ["products POST: fractional stock", () => postProduct(post("/api/products", { ...validProduct, stock: 1.5 })), /whole number/],
  ["products POST: negative stock", () => postProduct(post("/api/products", { ...validProduct, stock: -1 })), /negative/],
  ["products POST: empty name", () => postProduct(post("/api/products", { ...validProduct, name: "  " })), /name is required/],
  ["products POST: huge name", () => postProduct(post("/api/products", { ...validProduct, name: "x".repeat(201) })), /200/],
  ["products POST: missing category", () => postProduct(post("/api/products", { ...validProduct, category: undefined })), /category/],
  // --- products PUT (admin)
  ["products PUT: negative price", () => putProduct(post("/api/products/p1", { price: -1 }, "PUT"), { params: Promise.resolve({ id: "p1" }) }), /greater than 0/],
  ["products PUT: empty update", () => putProduct(post("/api/products/p1", {}, "PUT"), { params: Promise.resolve({ id: "p1" }) }), /nothing to update/],
  // --- products GET paging
  ["products GET: page=abc", () => getProducts(new NextRequest("http://localhost/api/products?page=abc")), /page/],
  ["products GET: page=0", () => getProducts(new NextRequest("http://localhost/api/products?page=0")), /page must be at least 1/],
  ["products GET: page=-2", () => getProducts(new NextRequest("http://localhost/api/products?page=-2")), /page/],
  ["products GET: limit=0", () => getProducts(new NextRequest("http://localhost/api/products?limit=0")), /limit must be at least 1/],
  ["products GET: limit=1.5", () => getProducts(new NextRequest("http://localhost/api/products?limit=1.5")), /limit/],
]

beforeEach(() => {
  jest.clearAllMocks()
  // Authenticated as an admin so the body, not the auth check, is what fails.
  ;(getAuthUser as jest.Mock).mockResolvedValue(ADMIN)
})

describe("invalid input is rejected with a 400 and a reason", () => {
  it.each(cases)("%s", async (_name, call, expected) => {
    const response = await call()

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({ error: expect.stringMatching(expected) })

    // Nothing was written or looked up on behalf of a bad request.
    for (const model of ["user", "product", "review", "wishlist", "passwordResetToken", "newsletterSubscriber"] as const) {
      const m = prisma[model] as unknown as Record<string, jest.Mock>
      for (const write of ["create", "update", "upsert", "delete", "deleteMany"]) {
        expect(m[write]).not.toHaveBeenCalled()
      }
    }
  })
})

describe("paging on GET /api/products", () => {
  it("defaults to page 1, limit 10 and never produces Infinity pages", async () => {
    const response = await getProducts(new NextRequest("http://localhost/api/products"))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.pagination).toMatchObject({ page: 1, limit: 10, pages: 0 })
    expect(prisma.product.findMany).toHaveBeenCalledWith(expect.objectContaining({ skip: 0, take: 10 }))
  })

  it("clamps an oversized limit to 100 as before", async () => {
    await getProducts(new NextRequest("http://localhost/api/products?limit=5000&page=3"))

    expect(prisma.product.findMany).toHaveBeenCalledWith(expect.objectContaining({ skip: 200, take: 100 }))
  })
})

describe("valid input still gets through", () => {
  it("creates a product and applies defaults for optional fields", async () => {
    ;(prisma.product.create as jest.Mock).mockResolvedValue({ id: "p1" })
    const { images: _i, stock: _s, featured: _f, ...minimal } = validProduct

    const response = await postProduct(post("/api/products", minimal))

    expect(response.status).toBe(200)
    expect(prisma.product.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ images: [], stock: 0, featured: false, price: 999.99 }),
    })
  })

  it("does not pass unknown fields (such as id or rating) to Prisma", async () => {
    ;(prisma.product.create as jest.Mock).mockResolvedValue({ id: "p1" })

    await postProduct(post("/api/products", { ...validProduct, id: "evil", rating: 5 }))

    const { data } = (prisma.product.create as jest.Mock).mock.calls[0][0]
    expect(data).not.toHaveProperty("id")
    expect(data).not.toHaveProperty("rating")
  })

  it("normalises the email on register", async () => {
    ;(prisma.user.findFirst as jest.Mock).mockResolvedValue(null)
    ;(prisma.user.findUnique as jest.Mock).mockResolvedValue(null)
    ;(prisma.user.create as jest.Mock).mockResolvedValue({ id: "u", name: "N", email: "a@b.co", role: "user" })

    await register(post("/api/auth/register", { name: " Nour ", email: " A@B.CO ", password: "password123" }))

    expect(prisma.user.create).toHaveBeenCalledWith({
      data: { name: "Nour", email: "a@b.co", password: "h" },
    })
  })

  it("lets a non-admin through to the 403, not the validator", async () => {
    ;(getAuthUser as jest.Mock).mockResolvedValue(USER)

    const response = await postProduct(post("/api/products", {}))

    expect(response.status).toBe(403)
  })
})
