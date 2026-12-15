import { NextRequest } from "next/server"

import { prisma } from "@/lib/prisma"
import { signToken } from "@/lib/auth"

/**
 * Fixtures for the real-database integration tests. Every row created through
 * `makeRun()` carries a unique tag so concurrent test files and re-runs never
 * collide, and `cleanup()` removes exactly what the run created.
 */
export const SHIPPING = {
  fullName: "Nour Hassan",
  email: "nour@example.com",
  address: "12 Nile St",
  city: "Cairo",
  state: "Cairo",
  zipCode: "11511",
  country: "Egypt",
  phone: "+201234567890",
}

export function makeRun(label: string) {
  const tag = `${label}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  const userIds: string[] = []
  let counter = 0

  async function createUser(role: "user" | "admin" = "user") {
    const user = await prisma.user.create({
      data: { name: `${role} ${tag}`, email: `${role}-${++counter}-${tag}@example.com`, password: "x", role },
    })
    userIds.push(user.id)
    const token = await signToken({ userId: user.id, email: user.email, role: user.role })
    return { user, token }
  }

  async function createProduct(stock: number, price = 20) {
    return prisma.product.create({
      data: { name: `Widget ${tag}`, description: "d", price, category: tag, stock },
    })
  }

  async function cleanup() {
    await prisma.order.deleteMany({ where: { userId: { in: userIds } } })
    await prisma.product.deleteMany({ where: { category: tag } })
    await prisma.user.deleteMany({ where: { id: { in: userIds } } })
  }

  return { tag, createUser, createProduct, cleanup }
}

/** A NextRequest as the browser would send it: JSON body, auth cookie. */
export function request(
  path: string,
  options: { method?: string; token?: string; body?: unknown; headers?: Record<string, string> } = {},
): NextRequest {
  return new NextRequest(`http://localhost${path}`, {
    method: options.method ?? (options.body === undefined ? "GET" : "POST"),
    headers: {
      ...(options.token ? { cookie: `auth-token=${options.token}` } : {}),
      ...options.headers,
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  })
}
