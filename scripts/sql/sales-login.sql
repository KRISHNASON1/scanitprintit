-- Run after salesmen.sql. Existing salespeople receive no access until an admin creates a login.
CREATE TABLE IF NOT EXISTS "SalesLogin" (
  "salespersonId" TEXT PRIMARY KEY REFERENCES "Salesperson"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "username" TEXT NOT NULL UNIQUE,
  "passwordHash" TEXT NOT NULL,
  "version" TEXT NOT NULL
);

-- Existing hash-only logins remain valid until an admin generates a replacement.
ALTER TABLE "SalesLogin" ADD COLUMN IF NOT EXISTS "encryptedPassword" TEXT;
