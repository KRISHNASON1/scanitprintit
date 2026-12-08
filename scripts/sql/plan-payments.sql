-- Plans bought in the Windows app (Cashfree). Run once in the Neon SQL Editor before deploying.
CREATE TABLE IF NOT EXISTS "ShopPlanPayment" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "plan" "ShopPlan" NOT NULL,
    "amountPaise" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "paidAt" TIMESTAMP(3),
    "paymentReference" TEXT,
    CONSTRAINT "ShopPlanPayment_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ShopPlanPayment_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ShopPlanPayment_amount_check" CHECK ("amountPaise" > 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS "ShopPlanPayment_paymentReference_key" ON "ShopPlanPayment"("paymentReference");
CREATE INDEX IF NOT EXISTS "ShopPlanPayment_shopId_createdAt_idx" ON "ShopPlanPayment"("shopId", "createdAt");

-- Check: should print plan_payments = 1
SELECT count(*) AS plan_payments FROM information_schema.tables WHERE table_name = 'ShopPlanPayment';
