import type { CreateIntentRequest, CreateOrderRequest } from "@/lib/contracts"

/** The values the checkout form collects. */
export interface CheckoutFormValues {
  fullName: string
  email: string
  phone: string
  address: string
  city: string
  state: string
  zipCode: string
  country: string
  paymentMethod: string
  notes: string
}

/** Cart lines carry display fields; only id and quantity are sent. */
export interface CartLine {
  id: string
  quantity: number
}

interface JsonRequest {
  method: "POST"
  headers: Record<string, string>
  body: string
}

function jsonPost(payload: unknown): JsonRequest {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  }
}

/**
 * Builds the POST /api/orders request. Prices and totals are deliberately not
 * sent: the server prices the order from the database.
 */
export function buildCreateOrderRequest(items: CartLine[], form: CheckoutFormValues): JsonRequest {
  const { paymentMethod, notes, ...shipping } = form
  const payload = {
    items: items.map(({ id, quantity }) => ({ id, quantity })),
    shippingDetails: { ...shipping, ...(notes.trim() ? { notes } : {}) },
    paymentMethod,
  } as CreateOrderRequest
  return jsonPost(payload)
}

/** Builds the POST /api/payment/create-intent request for an order that exists. */
export function buildCreateIntentRequest(orderId: string): JsonRequest {
  const payload: CreateIntentRequest = { orderId }
  return jsonPost(payload)
}

async function readError(response: Response, fallback: string): Promise<string> {
  try {
    const body = (await response.json()) as { error?: string }
    return body.error ?? fallback
  } catch {
    return fallback
  }
}

/** Step 1: create the order (reserves stock). */
export async function submitOrder(items: CartLine[], form: CheckoutFormValues): Promise<{ id: string }> {
  const response = await fetch("/api/orders", buildCreateOrderRequest(items, form))
  if (!response.ok) throw new Error(await readError(response, "Failed to create order"))
  return (await response.json()) as { id: string }
}

/** Step 2 (card only): ask the server for a payment intent for that order. */
export async function requestPaymentIntent(orderId: string): Promise<string> {
  const response = await fetch("/api/payment/create-intent", buildCreateIntentRequest(orderId))
  if (!response.ok) throw new Error(await readError(response, "Failed to initialize payment"))
  const { client_secret } = (await response.json()) as { client_secret: string }
  return client_secret
}
