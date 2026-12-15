# Payment flow

How card payments are meant to work, which parts are enforced by the server, and
the one part that is currently broken.

## Server side

1. The order already exists (see [order-lifecycle.md](order-lifecycle.md)).
2. `POST /api/payment/create-intent` takes `{ "orderId": "..." }`
   (`app/api/payment/create-intent/route.ts`). It loads the order scoped to the
   signed-in user (`{ id, userId }`), refuses anything that is not `pending`, and
   creates a Stripe PaymentIntent for `Math.round(order.total * 100)` cents in
   USD, with `orderId` and `userId` in the intent's metadata. It returns the
   intent's `client_secret`.
3. The browser confirms the payment with Stripe using that secret.
4. Stripe calls `POST /api/webhooks/stripe`
   (`app/api/webhooks/stripe/route.ts`):
   - the raw body is verified against `STRIPE_WEBHOOK_SECRET`; a missing header,
     bad signature or unset secret is rejected and nothing is processed,
   - `payment_intent.succeeded` marks the order `paid` (only if it is `pending`),
   - `payment_intent.payment_failed` returns the order's stock and marks it
     `payment_failed`,
   - other event types are acknowledged and ignored.

The amount charged comes from the stored order, never from the request. The
browser never decides that a payment succeeded; only the signed webhook does.

## What the webhook does not check

- It does not compare `intent.amount` with the order total before marking the
  order paid. It trusts the `orderId` in the intent metadata, which is set by this
  application's own `create-intent` route.
- It does not record Stripe event ids. Replay safety rests entirely on the
  `status = 'pending'` condition.
- `payment_failed` handling reads the order as pending and then updates it; two
  concurrent deliveries of the same event can both pass that check and both
  return the stock.

## Money

`Product.price`, `OrderItem.price` and `Order.total` are `Float` columns, and the
order total is summed with JavaScript numbers and rounded to two decimals. Cent
amounts for Stripe use `Math.round(total * 100)`.

## Known issue: card checkout from the UI does not work

`components/checkout-form.tsx` creates the intent by posting `{ amount: total }`
to `/api/payment/create-intent`, but the route requires `{ orderId }` and answers
400, so the card form shows "Failed to initialize payment". The order is only
created *after* the card step, which is the reverse of the order the server
expects (order first, then intent). Cash on delivery is unaffected, because it
skips the intent.

## Local webhook testing

```bash
stripe listen --forward-to localhost:3000/api/webhooks/stripe
```

Put the printed `whsec_...` value in `STRIPE_WEBHOOK_SECRET`.
