-- Up to 3 PCs per Shop ID. Run once in the Neon SQL Editor BEFORE deploying the website.
-- Safe to run twice.

-- 1. A shop may now have several agents (one per PC).
ALTER TABLE "Agent" DROP CONSTRAINT IF EXISTS "Agent_shopId_key";
DROP INDEX IF EXISTS "Agent_shopId_key";

ALTER TABLE "Agent" ADD COLUMN IF NOT EXISTS "deviceId" TEXT NOT NULL DEFAULT 'legacy';
ALTER TABLE "Agent" ADD COLUMN IF NOT EXISTS "deviceName" TEXT;
ALTER TABLE "Agent" ADD COLUMN IF NOT EXISTS "printModes" "PrintMode"[] NOT NULL DEFAULT ARRAY['BW', 'COLOR']::"PrintMode"[];
ALTER TABLE "Agent" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

CREATE UNIQUE INDEX IF NOT EXISTS "Agent_shopId_deviceId_key" ON "Agent"("shopId", "deviceId");
CREATE INDEX IF NOT EXISTS "Agent_tokenHash_idx" ON "Agent"("tokenHash");

-- 2. Remember which PC claimed an order, so no other PC can report on it or print it again.
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "claimedByAgentId" TEXT;
DO $$ BEGIN
  ALTER TABLE "Order" ADD CONSTRAINT "Order_claimedByAgentId_fkey"
    FOREIGN KEY ("claimedByAgentId") REFERENCES "Agent"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Check: should print agent_device_columns = 4 and order_claim_column = 1
SELECT
  (SELECT count(*) FROM information_schema.columns WHERE table_name = 'Agent' AND column_name IN ('deviceId', 'deviceName', 'printModes', 'createdAt')) AS agent_device_columns,
  (SELECT count(*) FROM information_schema.columns WHERE table_name = 'Order' AND column_name = 'claimedByAgentId') AS order_claim_column;
