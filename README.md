# NexMart — Full-Stack E-Commerce Platform

A fully-featured e-commerce web application inspired by Amazon, built with Next.js, Prisma and Stripe. It prices orders on the server, reserves stock transactionally and confirms payments through signed webhooks; the known gaps are listed under [Known issues](#known-issues) rather than hidden.

[![CI](https://github.com/Mahmod-mourad/e-commerce-platform-NexMart/actions/workflows/ci.yml/badge.svg)](https://github.com/Mahmod-mourad/e-commerce-platform-NexMart/actions/workflows/ci.yml)
[![Live Demo](https://img.shields.io/badge/live-nexmart--iota.vercel.app-4f8cff?logo=vercel&logoColor=white)](https://nexmart-iota.vercel.app)
[![Next.js](https://img.shields.io/badge/Next.js-15-black?logo=next.js&logoColor=white)](https://nextjs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-blue?logo=typescript&logoColor=white)](https://typescriptlang.org)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Prisma-336791?logo=postgresql&logoColor=white)](https://prisma.io)
[![Stripe](https://img.shields.io/badge/payments-Stripe-635BFF?logo=stripe&logoColor=white)](https://stripe.com)
[![Jest](https://img.shields.io/badge/tests-Jest-C21325?logo=jest&logoColor=white)](https://jestjs.io)

---

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Framework | Next.js 15 (App Router) |
| Language | TypeScript |
| UI | React 19 + Tailwind CSS + shadcn/ui |
| Database | PostgreSQL + Prisma ORM |
| Auth | JWT (jose) + HttpOnly Cookies |
| Payments | Stripe |
| Email | Nodemailer |
| Testing | Jest + React Testing Library |

---
## Screenshots

The storefront running against the seeded database — 32 products across 6 categories, with Arabic reviews and real checkout data.

![Home page](docs/screenshots/home.png)

*Home — hero, featured products, categories and deals.*

![Product listing](docs/screenshots/products.png)

*Product listing — search, filters, pagination and the category sidebar.*

![Product detail](docs/screenshots/product-detail.png)

*Product page — gallery, specs, reviews and related products.*

![Cart](docs/screenshots/cart.png)

*Cart — quantities, order summary and checkout.*

---
## Features

### Storefront
- Home page with hero section, featured products, categories, and deals
- Product listing with search, category filter, and pagination (max 100 per page)
- Product detail page with image gallery, reviews, and related products
- Dark / Light mode toggle
- Arabic / English language support (RTL-ready)

### Auth
- Register & Login with hashed passwords (bcrypt, 12 rounds)
- JWT stored in an HttpOnly, SameSite=Lax cookie (7-day expiry; `Secure` in production)
- Forgot password & reset password via emailed token
- Login and registration share one page (`/login`, with a Register tab)
- Next.js Middleware guards product writes, `/api/orders` and `/api/wishlist`; every handler also checks the session itself

### Shopping
- Cart (client-side with persistence)
- Wishlist (synced with database)
- Checkout form with shipping details
- Product reviews, one per customer per product
- Newsletter sign-up
- Order notification email to `ADMIN_EMAIL` (customer in cc), sent when the order is placed

### Orders and payment
- Stock is checked and reserved inside the same transaction that creates the
  order, using a conditional decrement, so two customers racing for the last
  unit cannot both succeed
- Stripe payment intents are created against an existing order and carry its id
- A signed Stripe webhook settles the order. The browser never decides that a
  payment succeeded
- The webhook is idempotent: Stripe delivers at least once, and a repeat
  delivery is a no-op rather than a second state change
- A failed payment releases the stock the order was holding
- Cash-on-delivery orders are created `pending` and stay that way (no fulfilment
  workflow exists)

How these fit together: [order lifecycle](docs/order-lifecycle.md),
[payment flow](docs/payment-flow.md), [security model](docs/security-model.md).

### Security
- Server-side price calculation — client prices are never trusted
- Stripe amounts read from the stored order, not from the request
- Webhook signature verification; without `STRIPE_WEBHOOK_SECRET` the endpoint
  refuses to process anything
- Mass-assignment protection on product create/update, and on profile updates —
  `role` is never read from a request body
- Changing an email or password requires the current password
- JWT verified from `lib/auth.ts` (single source of truth, no duplication)
- Order creation validates the cart, shipping address and payment method in
  `lib/validation.ts`; a malformed body answers 400. Other routes validate far
  less (see Known issues)
- Middleware guards product writes, `/api/orders` and `/api/wishlist`; the other
  authenticated routes check the session in their handlers
- Quantities must be whole numbers of at least 1, so a negative quantity cannot
  reduce an order total
- Pagination capped at 100 per page
- Users can only access their own orders and wishlist

See [SECURITY.md](SECURITY.md) for the reasoning behind each of these.

### Admin
- Admin dashboard to create, update, and delete products
- Role-based access control (`admin` / `user`)
- Admin routes protected by both Middleware and route-level checks

---

## Project Structure

```
├── app/
│   ├── page.tsx                  # Home
│   ├── products/                 # Product listing & detail
│   ├── cart/                     # Cart page
│   ├── checkout/                 # Checkout page
│   ├── orders/                   # Order history & detail
│   ├── wishlist/                 # Wishlist
│   ├── profile/                  # User profile
│   ├── admin/products/           # Admin product management
│   ├── login/                    # Login and register (tabbed)
│   ├── forgot-password/ | reset-password/
│   └── api/
│       ├── auth/                 # login, register, logout, me, forgot/reset-password
│       ├── products/             # CRUD products
│       ├── orders/               # Create & fetch orders, single order detail
│       ├── wishlist/             # Add, fetch, remove wishlist items
│       ├── reviews/              # Product reviews
│       ├── newsletter/           # Newsletter sign-up
│       ├── payment/              # Stripe payment intent (for an existing order)
│       └── webhooks/stripe/      # Payment confirmation from Stripe
├── components/                   # Reusable UI components
├── lib/
│   ├── auth.ts                   # JWT sign, verify, cookie helpers
│   ├── validation.ts             # Request body parsing and field validation
│   ├── stripe.ts                 # Stripe client (lazy, so tests need no key)
│   ├── email.ts                  # Nodemailer email sender
│   ├── translations.ts           # Arabic / English strings
│   └── prisma.ts                 # Prisma client singleton
├── prisma/
│   ├── schema.prisma             # DB models
│   ├── migrations/               # SQL migrations
│   └── seed.ts                   # Sample data seed script
├── docs/                         # Architecture notes and screenshots
├── middleware.ts                 # Route protection
└── __tests__/                    # Tests (Prisma is mocked)
```

---

## Getting Started

### The quick way

```bash
git clone https://github.com/Mahmod-mourad/e-commerce-platform-NexMart.git
cd e-commerce-platform-NexMart
docker compose up --build
```

`docker-compose.yml` starts PostgreSQL, and the `web` container runs
`prisma migrate deploy` and the seed before starting the server on
http://localhost:3000. It passes placeholder Stripe keys, so payments will not
work until you supply real test keys in the environment. CI builds the Docker
image but does not run the compose stack.

Seeded accounts:

| Role | Email | Password |
|---|---|---|
| admin | `admin@nexmart.local` | `Password123!` |
| customer | `customer@nexmart.local` | `Password123!` |

### Running it directly

**Prerequisites:** Node.js 20+, PostgreSQL 14+, and a Stripe account if you want
real payments. **Set `JWT_SECRET` to a real random value** (`openssl rand -base64 32`);
if it is missing, the code falls back to a hardcoded default.

```bash
npm ci
cp .env.example .env      # then fill in DATABASE_URL and JWT_SECRET
npx prisma migrate deploy
npm run seed
npm run dev
```

Every variable is documented inline in `.env.example`.

### Stripe webhooks

Orders stay `pending` until Stripe confirms the payment, and Stripe confirms it
by calling `/api/webhooks/stripe` — not the browser. For local development:

```bash
stripe listen --forward-to localhost:3000/api/webhooks/stripe
```

Copy the `whsec_...` it prints into `STRIPE_WEBHOOK_SECRET`. Without it the
webhook rejects every request, which is the correct behaviour: an endpoint that
marks orders paid must not accept unsigned calls.

---

## Available Scripts

```bash
npm run dev        # Start development server
npm run build      # Production build
npm run start      # Start production server
npm test           # Run tests
npm run test:watch # Run tests in watch mode
npm run typecheck  # tsc --noEmit
npm run lint       # ESLint
npm run seed       # Seed the database
npm run db:migrate # Apply migrations
```

---

## Tests and CI

```bash
npm test
```

54 tests in 6 suites across `__tests__/api` and `__tests__/lib`: order creation
and the stock guard, the Stripe webhook (signature rejection, repeat delivery,
stock release on failure), auth, products, email and the validation helpers.

All of them mock Prisma. They check the handlers' logic, but nothing runs against
a real database, so transactions and genuinely concurrent requests are untested.

`.github/workflows/ci.yml` runs on every push to `main` and every pull request.
The `Build and test` job starts PostgreSQL, applies migrations, seeds, then runs
typecheck, lint, tests and the production build; a second job builds the Docker
image. Whether failing checks block merging depends on the repository's branch
protection settings, which this repository's code does not control.

---

## Database Schema

```
User         — id, name, email, password, role, image
Product      — id, name, description, price, images[], category, brand, model, stock, rating, featured
Order        — id, userId, total, status, paymentMethod, shippingDetails (JSON)
OrderItem    — id, orderId, productId, quantity, price
Wishlist     — userId + productId (unique pair)
Review       — id, rating, comment, userId, productId
PasswordResetToken   — token (plain text), userId, expiresAt
NewsletterSubscriber — email (unique), subscribedAt
```

---

## API Endpoints

### Auth
| Method | Endpoint | Access |
|--------|----------|--------|
| POST | `/api/auth/register` | Public |
| POST | `/api/auth/login` | Public |
| POST | `/api/auth/logout` | Public |
| GET | `/api/auth/me` | Authenticated |
| PATCH | `/api/auth/me` | Authenticated |
| POST | `/api/auth/change-password` | Authenticated |
| POST | `/api/auth/forgot-password` | Public |
| POST | `/api/auth/reset-password` | Public |

### Products
| Method | Endpoint | Access |
|--------|----------|--------|
| GET | `/api/products` | Public |
| POST | `/api/products` | Admin |
| GET | `/api/products/:id` | Public |
| PUT | `/api/products/:id` | Admin |
| DELETE | `/api/products/:id` | Admin |

### Orders
| Method | Endpoint | Access |
|--------|----------|--------|
| GET | `/api/orders` | Authenticated (own orders only) |
| POST | `/api/orders` | Authenticated |
| GET | `/api/orders/:id` | Owner or admin |

### Reviews
| Method | Endpoint | Access |
|--------|----------|--------|
| GET | `/api/reviews?productId=` | Public |
| POST | `/api/reviews` | Verified purchasers only |

### Newsletter
| Method | Endpoint | Access |
|--------|----------|--------|
| POST | `/api/newsletter` | Public |

### Wishlist
| Method | Endpoint | Access |
|--------|----------|--------|
| GET | `/api/wishlist` | Authenticated |
| POST | `/api/wishlist` | Authenticated |
| DELETE | `/api/wishlist/:productId` | Authenticated |

### Payment
| Method | Endpoint | Access |
|--------|----------|--------|
| POST | `/api/payment/create-intent` | Order owner |
| POST | `/api/webhooks/stripe` | Stripe (signature-verified) |

---

## Known issues

These are verified against the code on `main`:

- **Paying by card from the checkout page fails.** The form posts `{ amount }` to
  `/api/payment/create-intent`, which requires `{ orderId }`. Cash on delivery
  works. Details in [docs/payment-flow.md](docs/payment-flow.md).
- **`JWT_SECRET` has a hardcoded fallback** in `lib/auth.ts`.
- **Input validation is uneven:** only order creation uses `lib/validation.ts`.
  `zod` is installed but not used.
- **No rate limiting** and no security headers.
- **Prices and totals are floats**; the webhook does not check the paid amount
  against the order total or record Stripe event ids.
- **Password reset tokens are stored in plain text.**
- **Credit-card orders that are never paid keep their stock reserved forever.**
- **`package.json` pins four dependencies to `latest`.**
- **The live demo at nexmart-iota.vercel.app returned HTTP 500 for `/products`
  and `/api/products` when this was written** (the home page loaded). The cause
  is not visible from this repository.

---

## License

MIT — see [LICENSE](LICENSE).
