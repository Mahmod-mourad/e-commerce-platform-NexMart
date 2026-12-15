# Security model

What is trusted, what is checked, and where the gaps are. This is a description of
`main`, not an aspiration; [SECURITY.md](../SECURITY.md) explains the reasoning
behind individual defences.

## Trust boundaries

| Input | Trusted? | Handling |
|---|---|---|
| Prices, totals | No | Read from the database; request values are ignored |
| Cart quantities, shipping address, payment method | No | Validated in `lib/validation.ts` on `POST /api/orders` |
| Session cookie | Verified | HS256 JWT checked by `lib/auth.ts` |
| Stripe webhook body | Only with a valid signature | `constructEvent` with `STRIPE_WEBHOOK_SECRET` |
| `role`, `userId` in request bodies | Never read | Taken from the verified token |

## Authentication

- Passwords are hashed with bcrypt (cost 12).
- The session is a JWT (`jose`, HS256, 7 days) in an `auth-token` cookie with
  `HttpOnly` and `SameSite=Lax`; `Secure` is set when `NODE_ENV` is `production`.
- **The signing secret falls back to a hardcoded string** in `lib/auth.ts` when
  `JWT_SECRET` is not set. Always set it; a deployment without it signs tokens
  with a value that is public in this repository.
- Password reset tokens are random 256-bit values emailed as a link. They are
  stored **in plain text** in `PasswordResetToken.token` and expire after six
  hours; the row is deleted when the token is used.
- Login returns the same `Invalid credentials` for an unknown email and a wrong
  password. Registration answers `409 Email already exists`, which reveals that an
  address has an account.

## Authorisation

- `middleware.ts` rejects unauthenticated or non-admin requests to product writes
  (`POST /api/products`, `PUT`/`DELETE /api/products/:id`) and unauthenticated
  requests to `/api/orders` (list and create) and `/api/wishlist`.
- Handlers check the session themselves as well (`getAuthUser`), including the
  routes the middleware does not match: `/api/orders/:id`, `/api/payment/*`,
  `/api/reviews`, `/api/auth/me`, `/api/auth/change-password`.
- Reads are scoped by owner in the query. `GET /api/orders/:id` answers 404, not
  403, for someone else's order.
- `PATCH /api/auth/me` can change `name` and `email`; changing the email requires
  the current password. `role` is never accepted.

## Input validation

Hand-written checks, not a schema library (`zod` is installed but unused):

- `lib/validation.ts` covers order creation. `POST /api/payment/create-intent`,
  change-password, profile updates, reviews and the newsletter route do their own
  inline checks.
- Register, login, forgot-password, reset-password, wishlist and product create /
  update destructure the request body with little or no validation: a malformed
  body is a 500, product `price` and `stock` are not range-checked, and there is
  no minimum password length at registration.
- `GET /api/products` caps `limit` at 100 but does not validate `page` or `limit`
  as numbers.

## Gaps, stated plainly

- No rate limiting on any route, including login and password reset.
- No security headers (CSP, HSTS, X-Frame-Options and so on) are configured.
- No CSRF token; `SameSite=Lax` is the only protection.
- The webhook does not verify the paid amount or de-duplicate by event id (see
  [payment-flow.md](payment-flow.md)).
- Money is stored as floating point.
- Tests mock Prisma: transactions, the stock race and access control are not
  exercised against a real database.
- Dependencies were not audited as part of this document.
