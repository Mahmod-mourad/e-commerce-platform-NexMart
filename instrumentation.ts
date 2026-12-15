/**
 * Runs once when the server boots (not during `next build`). Failing here turns a
 * missing or placeholder JWT_SECRET into a crash at startup rather than a 500 on
 * the first login.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { assertJwtSecretConfigured } = await import("@/lib/auth")
    assertJwtSecretConfigured()
  }
}
