import type { ZodTypeAny, z } from "zod"

import { ValidationError } from "@/lib/validation"

/**
 * Reads a JSON request body and validates it against a zod schema.
 *
 * Malformed JSON, a missing field and a wrong type all become a ValidationError,
 * which routes translate to a 400 — instead of a thrown TypeError becoming a 500.
 * The message is the first issue only, prefixed with the field path.
 */
export async function parseJson<S extends ZodTypeAny>(request: Request, schema: S): Promise<z.infer<S>> {
  let raw: unknown
  try {
    raw = await request.json()
  } catch {
    throw new ValidationError("request body must be valid JSON")
  }

  return parseWith(schema, raw)
}

export function parseWith<S extends ZodTypeAny>(schema: S, value: unknown): z.infer<S> {
  const result = schema.safeParse(value)
  if (result.success) return result.data

  const issue = result.error.issues[0]
  const path = issue.path.join(".")
  throw new ValidationError(path && !issue.message.includes(path) ? `${path}: ${issue.message}` : issue.message)
}
