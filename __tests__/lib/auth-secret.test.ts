/**
 * The JWT secret must never silently fall back to a value that is public in the
 * source repository. These tests load lib/auth fresh for each case because the
 * secret is resolved from the environment.
 */
const ORIGINAL_ENV = { ...process.env }

function loadAuth(env: Record<string, string | undefined>) {
  jest.resetModules()
  process.env = { ...ORIGINAL_ENV, ...env } as NodeJS.ProcessEnv
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require("@/lib/auth") as typeof import("@/lib/auth")
}

const PAYLOAD = { userId: "u1", email: "a@b.co", role: "user" }
const GOOD_SECRET = "a-long-random-secret-for-unit-tests-0123456789"

afterAll(() => {
  process.env = ORIGINAL_ENV
})

describe("JWT secret", () => {
  it("rejects a missing secret outside tests", async () => {
    const auth = loadAuth({ NODE_ENV: "production", JWT_SECRET: undefined })
    await expect(auth.signToken(PAYLOAD)).rejects.toThrow(/JWT_SECRET is not set/)
  })

  it("rejects a missing secret in development too", async () => {
    const auth = loadAuth({ NODE_ENV: "development", JWT_SECRET: undefined })
    await expect(auth.signToken(PAYLOAD)).rejects.toThrow(/JWT_SECRET is not set/)
  })

  it("rejects the old hardcoded default", async () => {
    const auth = loadAuth({
      NODE_ENV: "production",
      JWT_SECRET: "fallback-secret-change-in-production",
    })
    await expect(auth.signToken(PAYLOAD)).rejects.toThrow(/placeholder|default/i)
  })

  it("rejects the .env.example placeholder", async () => {
    const auth = loadAuth({
      NODE_ENV: "development",
      JWT_SECRET: "change-me-generate-with-openssl-rand-base64-32",
    })
    await expect(auth.signToken(PAYLOAD)).rejects.toThrow(/placeholder|default/i)
  })

  it("rejects a short secret", async () => {
    const auth = loadAuth({ NODE_ENV: "production", JWT_SECRET: "short" })
    await expect(auth.signToken(PAYLOAD)).rejects.toThrow(/at least 32/)
  })

  it("does not accept a token signed with the old default secret", async () => {
    const { SignJWT } = await import("jose")
    const forged = await new SignJWT({ ...PAYLOAD, role: "admin" })
      .setProtectedHeader({ alg: "HS256" })
      .setExpirationTime("1h")
      .sign(new TextEncoder().encode("fallback-secret-change-in-production"))

    const auth = loadAuth({ NODE_ENV: "production", JWT_SECRET: GOOD_SECRET })
    await expect(auth.verifyToken(forged)).resolves.toBeNull()
  })

  it("signs and verifies with a proper secret", async () => {
    const auth = loadAuth({ NODE_ENV: "production", JWT_SECRET: GOOD_SECRET })
    const token = await auth.signToken(PAYLOAD)
    await expect(auth.verifyToken(token)).resolves.toEqual(PAYLOAD)
  })

  it("uses a fixed test secret under NODE_ENV=test so unit tests need no setup", async () => {
    const auth = loadAuth({ NODE_ENV: "test", JWT_SECRET: undefined })
    const token = await auth.signToken(PAYLOAD)
    await expect(auth.verifyToken(token)).resolves.toEqual(PAYLOAD)
  })

  it("assertJwtSecretConfigured throws at startup instead of at first request", () => {
    const auth = loadAuth({ NODE_ENV: "production", JWT_SECRET: undefined })
    expect(() => auth.assertJwtSecretConfigured()).toThrow(/JWT_SECRET is not set/)
  })
})
