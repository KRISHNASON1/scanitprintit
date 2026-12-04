-- CreateEnum
CREATE TYPE "ShopPlan" AS ENUM ('MONTHLY', 'ANNUAL', 'LIFETIME');

-- CreateEnum
CREATE TYPE "ShopPayoutStatus" AS ENUM ('PREPARED', 'PAID', 'VOID');

-- AlterTable
ALTER TABLE "Shop" ADD COLUMN     "billingAnchorDay" INTEGER,
ADD COLUMN     "billingDueAt" TIMESTAMP(3),
ADD COLUMN     "billingPlan" "ShopPlan";

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "paidAt" TIMESTAMP(3),
ADD COLUMN     "paymentEnvironment" TEXT,
ADD COLUMN     "paymentIsTest" BOOLEAN,
ADD COLUMN     "printedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "OrderRefund" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "paymentReference" TEXT,
    "amountPaise" INTEGER NOT NULL,
    "refundedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OrderRefund_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShopPayout" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "status" "ShopPayoutStatus" NOT NULL DEFAULT 'PREPARED',
    "throughDate" TIMESTAMP(3) NOT NULL,
    "amountPaise" INTEGER NOT NULL,
    "transferReference" TEXT,
    "transferredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdBy" TEXT NOT NULL,
    "closedAt" TIMESTAMP(3),
    "closedBy" TEXT,

    CONSTRAINT "ShopPayout_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShopPayoutItem" (
    "payoutId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "amountPaise" INTEGER NOT NULL,

    CONSTRAINT "ShopPayoutItem_pkey" PRIMARY KEY ("payoutId","orderId")
);

-- CreateTable
CREATE TABLE "ShopBillingEntry" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "plan" "ShopPlan" NOT NULL,
    "amountPaise" INTEGER,
    "reference" TEXT,
    "receivedAt" TIMESTAMP(3),
    "periodStart" TIMESTAMP(3),
    "nextDueAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recordedBy" TEXT NOT NULL,

    CONSTRAINT "ShopBillingEntry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OrderRefund_orderId_idx" ON "OrderRefund"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "ShopPayout_transferReference_key" ON "ShopPayout"("transferReference");

-- CreateIndex
CREATE INDEX "ShopPayout_shopId_createdAt_idx" ON "ShopPayout"("shopId", "createdAt");

-- CreateIndex
CREATE INDEX "ShopPayoutItem_orderId_idx" ON "ShopPayoutItem"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "ShopBillingEntry_reference_key" ON "ShopBillingEntry"("reference");

-- CreateIndex
CREATE INDEX "ShopBillingEntry_shopId_createdAt_idx" ON "ShopBillingEntry"("shopId", "createdAt");

-- CreateIndex
CREATE INDEX "Order_shopId_paidAt_idx" ON "Order"("shopId", "paidAt");

-- CreateIndex
CREATE INDEX "Order_paidAt_idx" ON "Order"("paidAt");

-- AddForeignKey
ALTER TABLE "OrderRefund" ADD CONSTRAINT "OrderRefund_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShopPayout" ADD CONSTRAINT "ShopPayout_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShopPayoutItem" ADD CONSTRAINT "ShopPayoutItem_payoutId_fkey" FOREIGN KEY ("payoutId") REFERENCES "ShopPayout"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShopPayoutItem" ADD CONSTRAINT "ShopPayoutItem_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShopBillingEntry" ADD CONSTRAINT "ShopBillingEntry_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Guard financial records even if writes bypass the admin application.
CREATE UNIQUE INDEX "ShopPayout_one_open_per_shop" ON "ShopPayout"("shopId") WHERE "status" = 'PREPARED';
ALTER TABLE "ShopPayout" ADD CONSTRAINT "ShopPayout_positive_amount" CHECK ("amountPaise" > 0);
ALTER TABLE "ShopPayout" ADD CONSTRAINT "ShopPayout_transfer_details" CHECK (
  ("status" = 'PAID' AND "transferredAt" IS NOT NULL AND "transferReference" IS NOT NULL)
  OR ("status" <> 'PAID' AND "transferredAt" IS NULL AND "transferReference" IS NULL)
);
ALTER TABLE "ShopPayoutItem" ADD CONSTRAINT "ShopPayoutItem_positive_amount" CHECK ("amountPaise" > 0);
ALTER TABLE "OrderRefund" ADD CONSTRAINT "OrderRefund_positive_amount" CHECK ("amountPaise" > 0);
