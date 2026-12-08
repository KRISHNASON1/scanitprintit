ALTER TABLE "ShopTrial" ADD COLUMN IF NOT EXISTS "email" TEXT;

CREATE TABLE IF NOT EXISTS "AgentLoginAttempt" (
    "keyHash" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "windowStart" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AgentLoginAttempt_pkey" PRIMARY KEY ("keyHash")
);
CREATE INDEX IF NOT EXISTS "AgentLoginAttempt_windowStart_idx" ON "AgentLoginAttempt"("windowStart");
