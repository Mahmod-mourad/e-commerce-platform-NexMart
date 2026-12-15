import { dbReachable, describeDb } from "@/test-support/db"
import { makeRun, request } from "@/test-support/fixtures"
import { prisma } from "@/lib/prisma"

import { POST as createProduct } from "@/app/api/products/route"
import { PUT as updateProduct, DELETE as deleteProduct } from "@/app/api/products/[id]/route"
import { middleware } from "@/middleware"

describeDb("admin-only product writes and middleware (real database, real JWTs)", (it) => {
  const run = makeRun("admin")
  const ctx = (id: string) => ({ params: Promise.resolve({ id }) })
  const body = { name: "Admin Widget", description: "d", price: 12.5, category: run.tag, stock: 3 }

  afterAll(async () => {
    if (await dbReachable()) await run.cleanup()
    await prisma.$disconnect()
  })

  describe("route handlers", () => {
    it("lets an admin create, update and delete a product", async () => {
      const { token } = await run.createUser("admin")

      const created = await createProduct(request("/api/products", { token, body }))
      expect(created.status).toBe(200)
      const { id } = (await created.json()) as { id: string }

      const updated = await updateProduct(request(`/api/products/${id}`, { token, method: "PUT", body: { stock: 9 } }), ctx(id))
      expect(updated.status).toBe(200)
      expect((await prisma.product.findUniqueOrThrow({ where: { id } })).stock).toBe(9)

      expect((await deleteProduct(request(`/api/products/${id}`, { token, method: "DELETE" }), ctx(id))).status).toBe(200)
      expect(await prisma.product.findUnique({ where: { id } })).toBeNull()
    })

    it("forbids a signed-in non-admin from every write and leaves the row untouched", async () => {
      const { token } = await run.createUser("user")
      const product = await run.createProduct(5, 20)

      expect((await createProduct(request("/api/products", { token, body }))).status).toBe(403)
      expect(
        (await updateProduct(request(`/api/products/${product.id}`, { token, method: "PUT", body: { price: 1 } }), ctx(product.id))).status,
      ).toBe(403)
      expect((await deleteProduct(request(`/api/products/${product.id}`, { token, method: "DELETE" }), ctx(product.id))).status).toBe(403)

      const unchanged = await prisma.product.findUniqueOrThrow({ where: { id: product.id } })
      expect(Number(unchanged.price)).toBe(20)
    })

    it("answers 401 to anonymous and to garbage tokens", async () => {
      const product = await run.createProduct(5)

      expect((await createProduct(request("/api/products", { body }))).status).toBe(401)
      expect(
        (await deleteProduct(request(`/api/products/${product.id}`, { method: "DELETE", token: "not.a.jwt" }), ctx(product.id))).status,
      ).toBe(401)
      expect(await prisma.product.findUnique({ where: { id: product.id } })).not.toBeNull()
    })
  })

  describe("middleware", () => {
    const run2 = async (path: string, method: string, token?: string) => middleware(request(path, { method, token }))
    const passes = (res: Response) => res.headers.get("x-middleware-next") === "1"

    it("blocks anonymous product writes with 401 and non-admins with 403 before the route runs", async () => {
      const { token: userToken } = await run.createUser("user")

      expect((await run2("/api/products", "POST")).status).toBe(401)
      expect((await run2("/api/products/abc", "PUT")).status).toBe(401)
      expect((await run2("/api/products/abc", "DELETE", "garbage")).status).toBe(401)
      expect((await run2("/api/products", "POST", userToken)).status).toBe(403)
      expect((await run2("/api/products/abc", "DELETE", userToken)).status).toBe(403)
    })

    it("lets an admin through", async () => {
      const { token } = await run.createUser("admin")

      expect(passes(await run2("/api/products", "POST", token))).toBe(true)
      expect(passes(await run2("/api/products/abc", "PUT", token))).toBe(true)
    })

    it("leaves public product reads open", async () => {
      expect(passes(await run2("/api/products", "GET"))).toBe(true)
      expect(passes(await run2("/api/products/abc", "GET"))).toBe(true)
    })

    it("requires a session for orders and the wishlist", async () => {
      const { token } = await run.createUser("user")

      expect((await run2("/api/orders", "GET")).status).toBe(401)
      expect((await run2("/api/wishlist", "GET")).status).toBe(401)
      expect(passes(await run2("/api/orders", "GET", token))).toBe(true)
    })

    it("rejects a token signed with a different secret", async () => {
      const { SignJWT } = await import("jose")
      const forged = await new SignJWT({ userId: "x", email: "x@x.co", role: "admin" })
        .setProtectedHeader({ alg: "HS256" })
        .setExpirationTime("1h")
        .sign(new TextEncoder().encode("some-other-secret-that-is-not-the-apps"))

      expect((await run2("/api/products", "POST", forged)).status).toBe(401)
    })
  })
})
