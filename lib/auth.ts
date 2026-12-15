import { SignJWT, jwtVerify } from "jose"
import { cookies } from "next/headers"
import type { NextRequest } from "next/server"

/** Values that have appeared in this repository and must never sign a real token. */
const KNOWN_PLACEHOLDER_SECRETS = new Set([
  "fallback-secret-change-in-production",
  "change-me-generate-with-openssl-rand-base64-32",
])

const MIN_SECRET_LENGTH = 32

// Unit tests need to sign tokens without configuring anything. This value is only
// ever used when NODE_ENV is "test", which Jest sets and nothing else does.
const TEST_ONLY_SECRET = "jest-only-secret-never-used-outside-the-test-runner"

let cachedSecret: Uint8Array | null = null

/**
 * Resolves the signing key, refusing to guess.
 *
 * It used to fall back to a hardcoded string, so a deployment that forgot to set
 * JWT_SECRET would sign tokens with a key anyone can read on GitHub and forge an
 * admin session. It is resolved lazily (not at import) so `next build` does not
 * need runtime secrets; `assertJwtSecretConfigured` is called at server start.
 */
function getSecret(): Uint8Array {
  if (cachedSecret) return cachedSecret

  const configured = process.env.JWT_SECRET

  if (process.env.NODE_ENV === "test" && !configured) {
    cachedSecret = new TextEncoder().encode(TEST_ONLY_SECRET)
    return cachedSecret
  }

  if (!configured) {
    throw new Error("JWT_SECRET is not set. Generate one with: openssl rand -base64 32")
  }
  if (KNOWN_PLACEHOLDER_SECRETS.has(configured)) {
    throw new Error("JWT_SECRET is set to a placeholder/default value. Generate a real one with: openssl rand -base64 32")
  }
  if (configured.length < MIN_SECRET_LENGTH) {
    throw new Error(`JWT_SECRET must be at least ${MIN_SECRET_LENGTH} characters long`)
  }

  cachedSecret = new TextEncoder().encode(configured)
  return cachedSecret
}

/** Throws now if the secret is unusable. Called from instrumentation.ts at boot. */
export function assertJwtSecretConfigured(): void {
  getSecret()
}

export interface JWTPayload {
  userId: string
  email: string
  role: string
}

export async function signToken(payload: JWTPayload): Promise<string> {
  return new SignJWT(payload as unknown as Record<string, unknown>)
    .setProtectedHeader({ alg: "HS256" })
    .setExpirationTime("7d")
    .sign(getSecret())
}

export async function verifyToken(token: string): Promise<JWTPayload | null> {
  // Resolved outside the try: a misconfigured secret is a server fault and must
  // surface, not be reported as "this token is invalid".
  const secret = getSecret()
  try {
    const { payload } = await jwtVerify(token, secret)
    return {
      userId: payload.userId as string,
      email: payload.email as string,
      role: payload.role as string,
    }
  } catch {
    return null
  }
}

export async function getAuthUser(request: NextRequest): Promise<JWTPayload | null> {
  const token = request.cookies.get("auth-token")?.value
  if (!token) return null
  return verifyToken(token)
}

export async function setAuthCookie(token: string): Promise<void> {
  const cookieStore = await cookies()
  cookieStore.set("auth-token", token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 60 * 60 * 24 * 7, // 7 days
    path: "/",
  })
}

export async function clearAuthCookie(): Promise<void> {
  const cookieStore = await cookies()
  cookieStore.delete("auth-token")
}
