"use client"

import { useState } from "react"
import { loadStripe } from "@stripe/stripe-js"
import { Elements } from "@stripe/react-stripe-js"
import { useCart } from "@/hooks/use-cart"
import { CheckoutForm } from "@/components/checkout-form"
import { OrderSummary } from "@/components/order-summary"
import { useTranslations } from "@/hooks/use-translations"
import { useAuth } from "@/hooks/use-auth"
import { useRouter } from "next/navigation"
import { useToast } from "@/components/ui/use-toast"
import { submitOrder, type CheckoutFormValues } from "@/lib/checkout-client"

const stripePromise = loadStripe(process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY!)

export default function CheckoutPage() {
  const { t } = useTranslations()
  const { items, total, clearCart } = useCart()
  const { user } = useAuth()
  const router = useRouter()
  const { toast } = useToast()
  const [isSubmitting, setIsSubmitting] = useState(false)

  const placeOrder = async (formData: CheckoutFormValues): Promise<{ id: string }> => {
    if (!user) {
      router.push("/login?redirect=/checkout")
      throw new Error(t("checkout.error"))
    }

    setIsSubmitting(true)
    try {
      return await submitOrder(items, formData)
    } catch (error) {
      console.error("checkout failed:", error)
      toast({
        title: t("checkout.error"),
        description: error instanceof Error ? error.message : t("checkout.errorMessage"),
        variant: "destructive",
      })
      throw error
    } finally {
      setIsSubmitting(false)
    }
  }

  const completeCheckout = (orderId: string) => {
    clearCart()
    router.push(`/orders/${orderId}`)
    toast({
      title: t("checkout.success"),
      description: t("checkout.successMessage"),
    })
  }

  return (
    <div className="container mx-auto px-4 py-8">
      <h1 className="text-2xl font-bold mb-6">{t("checkout.title")}</h1>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
        <Elements stripe={stripePromise}>
          <CheckoutForm onPlaceOrder={placeOrder} onComplete={completeCheckout} isSubmitting={isSubmitting} />
        </Elements>
        <OrderSummary items={items} total={total} />
      </div>
    </div>
  )
}
