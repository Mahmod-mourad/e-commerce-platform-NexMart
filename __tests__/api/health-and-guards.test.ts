import { NextRequest } from "next/server"

jest.mock("@/lib/prisma", () => ({ prisma: { $queryRaw: jest.fn() } }))
jest.mock("@/lib/auth", () => ({ getAuthUser: jest.fn() }))

import { GET as health } from "@/app/api/health/route"
import { HttpError, errorResponse, requireAdmin, requireAuth } from "@/lib/api/http"
import { NotFoundError } from "@/lib/errors"
import { ValidationError } from "@/lib/validation"
import { prisma } from "@/lib/prisma"
import { getAuthUser } from "@/lib/auth"

const req = () => new NextRequest("http://localhost/x")

describe("GET /api/health", () => {
  it("is 200 when the database answers", async () => {
    ;(prisma.$queryRaw as jest.Mock).mockResolvedValue([{ "?column?": 1 }])

    const response = await health()

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ status: "ok", database: "up" })
    expect(response.headers.get("Cache-Control")).toBe("no-store")
  })

  it("is 503 without leaking the error when the database is down", async () => {
    ;(prisma.$queryRaw as jest.Mock).mockRejectedValue(new Error("connect ECONNREFUSED 10.0.0.5:5432 password=hunter2"))
    const errors = jest.spyOn(console, "error").mockImplementation(() => {})

    const response = await health()
    const text = JSON.stringify(await response.json())

    expect(response.status).toBe(503)
    expect(text).toContain("down")
    expect(text).not.toMatch(/ECONNREFUSED|hunter2|10\.0\.0\.5/)
    errors.mockRestore()
  })
})

describe("requireAuth / requireAdmin", () => {
  it("requireAuth returns the user, or throws a 401", async () => {
    ;(getAuthUser as jest.Mock).mockResolvedValueOnce({ userId: "u", email: "e", role: "user" })
    await expect(requireAuth(req())).resolves.toMatchObject({ userId: "u" })

    ;(getAuthUser as jest.Mock).mockResolvedValueOnce(null)
    await expect(requireAuth(req())).rejects.toMatchObject({ status: 401 })
  })

  it("requireAdmin: 401 anonymous, 403 for a user, passes an admin", async () => {
    ;(getAuthUser as jest.Mock).mockResolvedValueOnce(null)
    await expect(requireAdmin(req())).rejects.toMatchObject({ status: 401 })

    ;(getAuthUser as jest.Mock).mockResolvedValueOnce({ userId: "u", email: "e", role: "user" })
    await expect(requireAdmin(req())).rejects.toMatchObject({ status: 403 })

    ;(getAuthUser as jest.Mock).mockResolvedValueOnce({ userId: "a", email: "e", role: "admin" })
    await expect(requireAdmin(req())).resolves.toMatchObject({ role: "admin" })
  })
})

describe("errorResponse", () => {
  it.each([
    [new HttpError(403, "Forbidden"), 403, "Forbidden"],
    [new NotFoundError("Order not found"), 404, "Order not found"],
    [new ValidationError("bad quantity"), 400, "bad quantity"],
  ])("maps %s to its status", async (error, status, message) => {
    const response = errorResponse(error, "test")

    expect(response.status).toBe(status)
    await expect(response.json()).resolves.toEqual({ error: message })
  })

  it("turns anything else into an opaque 500 and logs it", async () => {
    const errors = jest.spyOn(console, "error").mockImplementation(() => {})

    const response = errorResponse(new Error("secret internals"), "label")

    expect(response.status).toBe(500)
    await expect(response.json()).resolves.toEqual({ error: "Internal server error" })
    expect(errors).toHaveBeenCalledWith("label:", expect.any(Error))
    errors.mockRestore()
  })
})
