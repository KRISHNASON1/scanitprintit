-- Apply as the database owner before publishing the Salesmen tab.
CREATE TABLE IF NOT EXISTS "Salesperson" (
  "id" TEXT PRIMARY KEY,
  "name" TEXT NOT NULL,
  "phone" TEXT,
  "commissionPaise" INTEGER NOT NULL DEFAULT 5000 CHECK ("commissionPaise" >= 0),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS "SalesShop" (
  "shopId" TEXT PRIMARY KEY REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "salespersonId" TEXT NOT NULL REFERENCES "Salesperson"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "assignedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "SalesShop_salespersonId_idx" ON "SalesShop"("salespersonId");

CREATE TABLE IF NOT EXISTS "SalesCommission" (
  "shopId" TEXT PRIMARY KEY REFERENCES "Shop"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "salespersonId" TEXT NOT NULL REFERENCES "Salesperson"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "amountPaise" INTEGER NOT NULL CHECK ("amountPaise" > 0),
  "reference" TEXT NOT NULL,
  "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "recordedBy" TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS "SalesCommission_salespersonId_recordedAt_idx"
  ON "SalesCommission"("salespersonId", "recordedAt");
