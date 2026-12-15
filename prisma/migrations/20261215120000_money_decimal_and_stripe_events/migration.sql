-- Money columns: DOUBLE PRECISION -> NUMERIC(12,2).
-- ROUND(x::numeric, 2) keeps every existing value at cent precision; the app only
-- ever wrote two decimal places, so nothing visible changes. Casting through
-- numeric first avoids ROUND(double precision, int), which does not exist.
ALTER TABLE "Product"   ALTER COLUMN "price" TYPE DECIMAL(12,2) USING ROUND("price"::numeric, 2);
ALTER TABLE "Order"     ALTER COLUMN "total" TYPE DECIMAL(12,2) USING ROUND("total"::numeric, 2);
ALTER TABLE "OrderItem" ALTER COLUMN "price" TYPE DECIMAL(12,2) USING ROUND("price"::numeric, 2);

-- Stripe events already processed (webhook idempotency).
CREATE TABLE "StripeEvent" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StripeEvent_pkey" PRIMARY KEY ("id")
);
