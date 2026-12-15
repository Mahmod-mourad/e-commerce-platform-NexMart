# Order lifecycle

How an order is created, what states it moves through, and what happens to stock.
Everything here describes the code on `main`; file names are given so each claim
can be checked.

## Creating an order

`POST /api/orders` (`app/api/orders/route.ts`), signed-in users only.

1. The body is checked by `lib/validation.ts`: 1-50 distinct cart lines, each a
   whole quantity from 1 to 99; a complete shipping address; a payment method of
   `credit_card` or `cash_on_delivery`.
2. One database transaction then:
   - reads the products (price and stock come from the database, never from the
     request),
   - rejects the order if a product is missing or short of stock,
   - decrements stock with a conditional `updateMany` (`stock >= quantity`), so
     two buyers racing for the last unit cannot both succeed; the loser updates
     zero rows and the whole transaction rolls back,
   - writes the order with status `pending` and its line items. Line prices are
     copied from the product at that moment.
3. After the transaction commits, a notification email is sent to `ADMIN_EMAIL`
   with the customer in cc. A failure here is logged and does not fail the order.

Stock is therefore **reserved at order creation**, not at payment.

## States

| Status | Set by | Meaning |
|---|---|---|
| `pending` | order creation | Created, stock reserved, not settled |
| `paid` | Stripe webhook, `payment_intent.succeeded` | Stripe confirmed the payment |
| `payment_failed` | Stripe webhook, `payment_intent.payment_failed` | Payment failed; reserved stock was returned |

```
            create order
                 |
                 v
             [pending] --- payment_intent.succeeded ----> [paid]
                 |
                 +-------- payment_intent.payment_failed -> [payment_failed]
                           (stock returned)
```

Only `pending` orders move. The webhook updates are scoped to
`status = 'pending'`, so a late or repeated event cannot change an order that is
already settled.

The order detail page can also render `processing`, `shipped`, `delivered` and
`cancelled` (the seed data uses `shipped` and `delivered`), but **no code path
sets them**: there is no admin order management or fulfilment step.

## Cash on delivery

A `cash_on_delivery` order is created `pending` and nothing ever changes it. No
payment is expected, so no webhook arrives. Its stock stays reserved.

## What does not exist

- **No expiry.** A `credit_card` order that is never paid stays `pending` and
  keeps its stock reserved indefinitely. The only thing that returns stock is a
  `payment_failed` event, which Stripe sends when a payment attempt fails, not
  when a customer walks away.
- **No cancellation** by the customer or an admin.
- **No `payment_intent.canceled` handling.**

## Reviews

A review requires an `OrderItem` on a `paid` order of the same user
(`app/api/reviews/route.ts`). Cash-on-delivery orders never reach `paid`, so they
cannot be used to review a product.
