import { NextResponse, type NextRequest } from "next/server"

import { getAuthUser, type JWTPayload } from "@/lib/auth"
import { NotFoundError } from "@/lib/errors"
import { ValidationError } from "@/lib/validation"

/** An error that already knows its HTTP status; routes turn it into a response. */
export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message)
    this.name = "HttpError"
  }
}

/** The signed-in user, or an HttpError(401). */
export async function requireAuth(request: NextRequest): Promise<JWTPayload> {
  const user = await getAuthUser(request)
  if (!user) throw new HttpError(401, "Unauthorized")
  return user
}

/** The signed-in admin: 401 when anonymous, 403 when signed in as anyone else. */
export async function requireAdmin(request: NextRequest): Promise<JWTPayload> {
  const user = await requireAuth(request)
  if (user.role !== "admin") throw new HttpError(403, "Forbidden")
  return user
}

/**
 * One place that maps errors to responses: HttpError keeps its status,
 * NotFoundError is a 404, ValidationError is a 400 with its message, anything else is logged and
 * becomes an opaque 500 so internals never reach the client.
 */
export function errorResponse(error: unknown, label: string): NextResponse {
  if (error instanceof HttpError) {
    return NextResponse.json({ error: error.message }, { status: error.status })
  }
  if (error instanceof NotFoundError) {
    return NextResponse.json({ error: error.message }, { status: 404 })
  }
  if (error instanceof ValidationError) {
    return NextResponse.json({ error: error.message }, { status: 400 })
  }

  console.error(`${label}:`, error)
  return NextResponse.json({ error: "Internal server error" }, { status: 500 })
}
