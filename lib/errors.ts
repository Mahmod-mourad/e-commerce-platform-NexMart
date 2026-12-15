/**
 * Domain errors thrown by services. They carry no HTTP vocabulary; the route layer
 * (lib/api/http.ts) decides what status each one becomes.
 */
export class NotFoundError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "NotFoundError"
  }
}
