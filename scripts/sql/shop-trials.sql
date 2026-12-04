CREATE TABLE "ShopTrial" (
    "shopId" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "activationHash" TEXT NOT NULL,
    "sourceHash" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "convertedAt" TIMESTAMP(3),
    CONSTRAINT "ShopTrial_pkey" PRIMARY KEY ("shopId"),
    CONSTRAINT "ShopTrial_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ShopTrial_time_check" CHECK ("endsAt" > "startedAt")
);
CREATE UNIQUE INDEX "ShopTrial_phone_key" ON "ShopTrial"("phone");
CREATE UNIQUE INDEX "ShopTrial_activationHash_key" ON "ShopTrial"("activationHash");
CREATE INDEX "ShopTrial_sourceHash_idx" ON "ShopTrial"("sourceHash");
