-- Additive setup for the existing database (this repo has no migration baseline).
-- Does not change orders, documents, payments, users, or existing agents.
CREATE TABLE IF NOT EXISTS "AgentDiagnostic" (
  "agentId" TEXT NOT NULL REFERENCES "Agent"("id") ON DELETE CASCADE,
  "id" TEXT NOT NULL,
  "shopId" TEXT NOT NULL,
  "timestamp" TIMESTAMP(3) NOT NULL,
  "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "version" TEXT NOT NULL,
  "level" TEXT NOT NULL,
  "stage" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "message" TEXT NOT NULL,
  "orderId" TEXT,
  "attemptId" TEXT,
  "fileId" TEXT,
  "data" JSONB NOT NULL,
  PRIMARY KEY ("agentId", "id")
);
CREATE INDEX IF NOT EXISTS "AgentDiagnostic_shopId_receivedAt_idx" ON "AgentDiagnostic"("shopId", "receivedAt");
CREATE INDEX IF NOT EXISTS "AgentDiagnostic_orderId_receivedAt_idx" ON "AgentDiagnostic"("orderId", "receivedAt");
CREATE INDEX IF NOT EXISTS "AgentDiagnostic_receivedAt_idx" ON "AgentDiagnostic"("receivedAt");
