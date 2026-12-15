/** @jest-environment jsdom */
import { render, screen, fireEvent, waitFor } from "@testing-library/react"

const confirmCardPayment = jest.fn()
jest.mock("@stripe/react-stripe-js", () => ({
  useStripe: () => ({ confirmCardPayment }),
  useElements: () => ({ getElement: () => ({}) }),
  CardElement: () => null,
}))
jest.mock("@/hooks/use-translations", () => ({ useTranslations: () => ({ t: (k: string) => k }) }))
jest.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: { name: "Nour", email: "nour@example.com" } }),
}))

import { CheckoutForm } from "@/components/checkout-form"

// Radix's radio group measures with ResizeObserver, which jsdom lacks.
global.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const calls: string[] = []

beforeEach(() => {
  jest.clearAllMocks()
  calls.length = 0
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    calls.push(`${url} ${init?.body}`)
    return { ok: true, json: async () => ({ client_secret: "secret_1" }) } as Response
  }) as unknown as typeof fetch
})

function fillAndSubmit(container: HTMLElement) {
  for (const name of ["phone", "address", "city", "state", "zipCode", "country"]) {
    fireEvent.change(container.querySelector(`[name=${name}]`)!, { target: { value: "x" } })
  }
  fireEvent.click(screen.getByLabelText("checkout.creditCard"))
  fireEvent.submit(container.querySelector("form")!)
}

describe("CheckoutForm card flow", () => {
  it("creates the order, then requests an intent for that order id, then confirms and completes", async () => {
    confirmCardPayment.mockResolvedValue({ paymentIntent: { status: "succeeded", id: "pi_1" } })
    const onPlaceOrder = jest.fn(async () => {
      calls.push("placeOrder")
      return { id: "order-42" }
    })
    const onComplete = jest.fn()

    const { container } = render(<CheckoutForm onPlaceOrder={onPlaceOrder} onComplete={onComplete} isSubmitting={false} />)
    fillAndSubmit(container)

    await waitFor(() => expect(onComplete).toHaveBeenCalledWith("order-42"))
    expect(calls[0]).toBe("placeOrder")
    expect(calls[1]).toBe('/api/payment/create-intent {"orderId":"order-42"}')
    expect(confirmCardPayment).toHaveBeenCalledWith("secret_1", expect.anything())
  })

  it("does not create a second order when a declined card is retried", async () => {
    confirmCardPayment
      .mockResolvedValueOnce({ error: { message: "Your card was declined." } })
      .mockResolvedValueOnce({ paymentIntent: { status: "succeeded", id: "pi_1" } })
    const onPlaceOrder = jest.fn(async () => ({ id: "order-42" }))
    const onComplete = jest.fn()

    const { container } = render(<CheckoutForm onPlaceOrder={onPlaceOrder} onComplete={onComplete} isSubmitting={false} />)
    fillAndSubmit(container)
    await screen.findByText("Your card was declined.")
    fireEvent.submit(container.querySelector("form")!)

    await waitFor(() => expect(onComplete).toHaveBeenCalledWith("order-42"))
    expect(onPlaceOrder).toHaveBeenCalledTimes(1)
  })
})
