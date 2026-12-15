"use client"

import type React from "react"
import { useRef, useState } from "react"
import { useTranslations } from "@/hooks/use-translations"
import { useAuth } from "@/hooks/use-auth"
import { requestPaymentIntent, type CheckoutFormValues } from "@/lib/checkout-client"
import { useStripe, useElements, CardElement } from "@stripe/react-stripe-js"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Textarea } from "@/components/ui/textarea"

type FormData = CheckoutFormValues

interface CheckoutFormProps {
  /** Creates the order (reserving stock) and resolves with its id. */
  onPlaceOrder: (data: FormData) => Promise<{ id: string }>
  /** Called once the order exists and, for cards, the payment has been confirmed. */
  onComplete: (orderId: string) => void
  isSubmitting: boolean
}

export function CheckoutForm({ onPlaceOrder, onComplete, isSubmitting }: CheckoutFormProps) {
  const { t } = useTranslations()
  const { user } = useAuth()
  const stripe = useStripe()
  const elements = useElements()
  const [cardError, setCardError] = useState<string | null>(null)
  const [processingPayment, setProcessingPayment] = useState(false)

  const [formData, setFormData] = useState<FormData>({
    fullName: user?.name || "",
    email: user?.email || "",
    phone: "",
    address: "",
    city: "",
    state: "",
    zipCode: "",
    country: "",
    paymentMethod: "cash_on_delivery",
    notes: "",
  })

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const { name, value } = e.target
    setFormData((prev) => ({ ...prev, [name]: value }))
  }

  const handleRadioChange = (value: string) => {
    setFormData((prev) => ({ ...prev, paymentMethod: value }))
    setCardError(null)
  }

  // An order that was created but not yet paid. Kept so a declined card can be
  // retried against the same order instead of reserving the stock a second time.
  const unpaidOrderId = useRef<string | null>(null)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()

    if (formData.paymentMethod !== "credit_card") {
      try {
        const order = await onPlaceOrder(formData)
        onComplete(order.id)
      } catch {
        // The page has already shown the reason in a toast.
      }
      return
    }

    if (!stripe || !elements) return

    setCardError(null)
    setProcessingPayment(true)

    try {
      // 1. The order must exist first: the intent is created for its id and total.
      if (!unpaidOrderId.current) {
        unpaidOrderId.current = (await onPlaceOrder(formData)).id
      }
      const orderId = unpaidOrderId.current

      // 2. Ask the server for an intent for that order.
      let clientSecret: string
      try {
        clientSecret = await requestPaymentIntent(orderId)
      } catch (error) {
        // The order can no longer be paid (for example it was already failed), so
        // the next attempt has to start from a fresh order.
        unpaidOrderId.current = null
        setCardError(error instanceof Error ? error.message : "Failed to initialize payment. Please try again.")
        return
      }

      const cardElement = elements.getElement(CardElement)
      if (!cardElement) {
        setCardError("Card element not found.")
        return
      }

      // 3. Confirm with Stripe, then 4. hand over to the page to redirect.
      const { error, paymentIntent } = await stripe.confirmCardPayment(clientSecret, {
        payment_method: { card: cardElement },
      })

      if (error) {
        setCardError(error.message || "Payment failed. Please check your card details.")
        return
      }

      if (paymentIntent?.status === "succeeded") {
        unpaidOrderId.current = null
        onComplete(orderId)
      }
    } catch (error) {
      setCardError(error instanceof Error ? error.message : "Something went wrong. Please try again.")
    } finally {
      setProcessingPayment(false)
    }
  }

  const isLoading = isSubmitting || processingPayment

  return (
    <form onSubmit={handleSubmit}>
      <Card>
        <CardHeader>
          <CardTitle>{t("checkout.shippingInformation")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 gap-4">
            <div className="space-y-2">
              <Label htmlFor="fullName">{t("checkout.fullName")}</Label>
              <Input id="fullName" name="fullName" value={formData.fullName} onChange={handleChange} required />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="email">{t("checkout.email")}</Label>
                <Input id="email" name="email" type="email" value={formData.email} onChange={handleChange} required />
              </div>
              <div className="space-y-2">
                <Label htmlFor="phone">{t("checkout.phone")}</Label>
                <Input id="phone" name="phone" type="tel" value={formData.phone} onChange={handleChange} required />
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="address">{t("checkout.address")}</Label>
              <Input id="address" name="address" value={formData.address} onChange={handleChange} required />
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="city">{t("checkout.city")}</Label>
                <Input id="city" name="city" value={formData.city} onChange={handleChange} required />
              </div>
              <div className="space-y-2">
                <Label htmlFor="state">{t("checkout.state")}</Label>
                <Input id="state" name="state" value={formData.state} onChange={handleChange} required />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="zipCode">{t("checkout.zipCode")}</Label>
                <Input id="zipCode" name="zipCode" value={formData.zipCode} onChange={handleChange} required />
              </div>
              <div className="space-y-2">
                <Label htmlFor="country">{t("checkout.country")}</Label>
                <Input id="country" name="country" value={formData.country} onChange={handleChange} required />
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>{t("checkout.paymentMethod")}</CardTitle>
        </CardHeader>
        <CardContent>
          <RadioGroup value={formData.paymentMethod} onValueChange={handleRadioChange} className="space-y-3">
            <div className="flex items-center space-x-2">
              <RadioGroupItem value="cash_on_delivery" id="cash_on_delivery" />
              <Label htmlFor="cash_on_delivery">{t("checkout.cashOnDelivery")}</Label>
            </div>
            <div className="flex items-center space-x-2">
              <RadioGroupItem value="credit_card" id="credit_card" />
              <Label htmlFor="credit_card">{t("checkout.creditCard") || "Credit Card"}</Label>
            </div>
          </RadioGroup>

          {formData.paymentMethod === "credit_card" && (
            <div className="mt-4 p-4 border rounded-md bg-muted/30">
              <Label className="text-sm font-medium mb-2 block">Card Details</Label>
              <CardElement
                options={{
                  style: {
                    base: {
                      fontSize: "16px",
                      color: "#424770",
                      "::placeholder": { color: "#aab7c4" },
                    },
                    invalid: { color: "#9e2146" },
                  },
                }}
              />
              {cardError && <p className="mt-2 text-sm text-destructive">{cardError}</p>}
            </div>
          )}

          <div className="mt-6 space-y-2">
            <Label htmlFor="notes">{t("checkout.orderNotes")}</Label>
            <Textarea
              id="notes"
              name="notes"
              placeholder={t("checkout.notesPlaceholder")}
              value={formData.notes}
              onChange={handleChange}
            />
          </div>
        </CardContent>
      </Card>

      <Button type="submit" className="w-full mt-6" disabled={isLoading}>
        {isLoading ? t("checkout.processing") : t("checkout.placeOrder")}
      </Button>
    </form>
  )
}
