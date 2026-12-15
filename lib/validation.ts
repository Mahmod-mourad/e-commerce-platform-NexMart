/**
 * Request-body checks shared by the API routes.
 *
 * Field-level checks live in zod schemas (lib/contracts.ts, lib/api/parse.ts);
 * what remains here is the error type routes translate to a 400.
 */

export class ValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "ValidationError"
  }
}

/** Reads and parses a JSON body, turning malformed JSON into a ValidationError. */
export async function readJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json()
  } catch {
    throw new ValidationError("request body must be valid JSON")
  }
}
