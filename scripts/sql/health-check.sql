-- ScanItPrintIt database health check.
-- READ ONLY: it runs two SELECTs and cannot change anything. It shows no passwords, tokens, customer
-- names or documents.
--
-- Neon console → SQL Editor → project print-project, branch production, database neondb.
-- Paste this whole file and run it. Each row says OK, LOOK (needs attention) or INFO.

-- Part 1: does the database have everything the website expects?
WITH expected(tbl, cols) AS (VALUES
    ('Agent', 'id shopId deviceId deviceName printModes tokenHash status selectedPrinter lastSeenAt createdAt'),
    ('AgentDiagnostic', 'agentId id shopId timestamp receivedAt version level stage code message orderId attemptId fileId data'),
    ('AgentLoginAttempt', 'keyHash count windowStart'),
    ('File', 'id orderId originalName cloudinaryUrl convertedPdfUrl status expiresAt'),
    ('Order', 'id orderNumber shopId customerName status paymentReference cashfreeOrderId paidAt paymentEnvironment paymentIsTest printedAt totalAmount printSubtotal platformCharge pageCount settings createdAt updatedAt claimedByAgentId'),
    ('OrderRefund', 'id orderId paymentReference amountPaise refundedAt'),
    ('PairingCode', 'id code shopId expiresAt createdAt'),
    ('SalesCommission', 'shopId salespersonId amountPaise reference recordedAt recordedBy'),
    ('SalesLogin', 'encryptedPassword salespersonId username passwordHash version'),
    ('SalesShop', 'shopId salespersonId assignedAt'),
    ('Salesperson', 'id name phone commissionPaise createdAt'),
    ('Shop', 'id name slug address payoutPhone status autoPrintEnabled isTestShop simulationEnabled minimumOrderAmount billingStartDate billingPlan billingDueAt billingAnchorDay createdAt updatedAt'),
    ('ShopBillingEntry', 'id shopId plan amountPaise reference receivedAt periodStart nextDueAt createdAt recordedBy'),
    ('ShopPayout', 'id shopId status throughDate amountPaise transferReference transferredAt createdAt createdBy closedAt closedBy'),
    ('ShopPayoutItem', 'payoutId orderId amountPaise'),
    ('ShopPlanPayment', 'id shopId plan amountPaise createdAt paidAt paymentReference'),
    ('ShopPricingTier', 'id shopId mode minPages maxPages pricePerPage'),
    ('ShopTrial', 'shopId phone activationHash sourceHash startedAt endsAt convertedAt payoutDetails email'),
    ('User', 'id username password role shopId createdAt updatedAt')
), indexes AS (
  SELECT i.indisunique AS is_unique, c.relname || '(' || string_agg(a.attname, ',' ORDER BY k.ord) || ')' AS rule
  FROM pg_index i
  JOIN pg_class c ON c.oid = i.indrelid AND c.relnamespace = 'public'::regnamespace
  CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY k(num, ord)
  JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.num
  WHERE i.indpred IS NULL
  GROUP BY i.indexrelid, i.indisunique, c.relname
), missing(part, item) AS (
  SELECT 'Tables and columns', e.tbl || '.' || col
  FROM expected e CROSS JOIN LATERAL unnest(string_to_array(e.cols, ' ')) col
  WHERE NOT EXISTS (SELECT 1 FROM information_schema.columns c
    WHERE c.table_schema = 'public' AND c.table_name = e.tbl AND c.column_name = col)
  UNION ALL
  SELECT 'No-duplicate rules', rule
  FROM unnest(string_to_array('Agent(id) Agent(shopId,deviceId) AgentDiagnostic(agentId,id) AgentLoginAttempt(keyHash) File(id) Order(id) Order(orderNumber) OrderRefund(id) PairingCode(code) PairingCode(id) SalesCommission(shopId) SalesLogin(salespersonId) SalesLogin(username) SalesShop(shopId) Salesperson(id) Shop(id) Shop(slug) ShopBillingEntry(id) ShopBillingEntry(reference) ShopPayout(id) ShopPayout(transferReference) ShopPayoutItem(payoutId,orderId) ShopPlanPayment(id) ShopPlanPayment(paymentReference) ShopPricingTier(id) ShopTrial(activationHash) ShopTrial(phone) ShopTrial(shopId) User(id) User(shopId) User(username)', ' ')) rule
  WHERE NOT EXISTS (SELECT 1 FROM indexes i WHERE i.is_unique AND i.rule = rule.rule)
  UNION ALL
  SELECT 'Links between tables', name
  FROM unnest(string_to_array('AgentDiagnostic_agentId_fkey Agent_shopId_fkey File_orderId_fkey OrderRefund_orderId_fkey Order_claimedByAgentId_fkey Order_shopId_fkey PairingCode_shopId_fkey SalesCommission_salespersonId_fkey SalesCommission_shopId_fkey SalesLogin_salespersonId_fkey SalesShop_salespersonId_fkey SalesShop_shopId_fkey ShopBillingEntry_shopId_fkey ShopPayoutItem_orderId_fkey ShopPayoutItem_payoutId_fkey ShopPayout_shopId_fkey ShopPlanPayment_shopId_fkey ShopPricingTier_shopId_fkey ShopTrial_shopId_fkey User_shopId_fkey', ' ')) name
  WHERE NOT EXISTS (SELECT 1 FROM pg_constraint WHERE contype = 'f' AND conname = name)
  UNION ALL
  SELECT 'Money safety rules', name
  FROM unnest(ARRAY['OrderRefund_positive_amount', 'ShopPayout_positive_amount', 'ShopPayout_transfer_details',
    'ShopPayoutItem_positive_amount', 'ShopPlanPayment_amount_check', 'ShopTrial_time_check', 'ShopPayout_one_open_per_shop']) name
  WHERE NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = name)
    AND NOT EXISTS (SELECT 1 FROM pg_class WHERE relname = name)
  UNION ALL
  SELECT 'Speed indexes', rule
  FROM unnest(string_to_array('Agent(tokenHash) AgentDiagnostic(orderId,receivedAt) AgentDiagnostic(receivedAt) AgentDiagnostic(shopId,receivedAt) AgentLoginAttempt(windowStart) File(orderId) Order(cashfreeOrderId) Order(paidAt) Order(shopId) Order(shopId,paidAt) Order(status) OrderRefund(orderId) PairingCode(code) SalesCommission(salespersonId,recordedAt) SalesShop(salespersonId) ShopBillingEntry(shopId,createdAt) ShopPayout(shopId,createdAt) ShopPayoutItem(orderId) ShopPlanPayment(shopId,createdAt) ShopPricingTier(shopId) ShopTrial(sourceHash)', ' ')) rule
  WHERE NOT EXISTS (SELECT 1 FROM indexes i WHERE i.rule = rule.rule)
)
SELECT CASE WHEN count(m.item) = 0 THEN 'OK' ELSE 'LOOK' END AS result, p.part AS "check",
  coalesce('Missing: ' || string_agg(m.item, ', ' ORDER BY m.item), 'All present') AS detail
FROM unnest(ARRAY['Tables and columns', 'No-duplicate rules', 'Links between tables', 'Money safety rules', 'Speed indexes']) WITH ORDINALITY p(part, ord)
LEFT JOIN missing m ON m.part = p.part
GROUP BY p.part, p.ord ORDER BY p.ord;

-- Part 2: who has access, does anything look tampered with, and is there room to grow?
SELECT result, "check", detail FROM (
  SELECT 1 AS n, 'Website admins' AS "check",
    CASE WHEN count(*) = 1 AND min("updatedAt") >= '2026-12-25' THEN 'OK' ELSE 'LOOK' END AS result,
    coalesce(string_agg(username || ' (created ' || "createdAt"::date || ', password last set ' || "updatedAt"::date || ')', '; ' ORDER BY "createdAt"), 'None')
      || '. There should be only yours, with a password set after 25 Dec 2026.' AS detail
  FROM "User" WHERE role = 'PLATFORM_ADMIN'
  UNION ALL
  SELECT 2, 'Database logins', 'INFO',
    string_agg(rolname || CASE WHEN rolsuper THEN ' (superuser)' ELSE '' END, ', ' ORDER BY rolname)
      || '. Expect neondb_owner and names Neon manages itself, such as cloud_admin. Anything else needs checking.'
  FROM pg_roles WHERE rolcanlogin
  UNION ALL
  SELECT 3, 'Tables open to every login', CASE WHEN count(*) = 0 THEN 'OK' ELSE 'LOOK' END,
    coalesce(string_agg(DISTINCT table_name::text, ', '), 'None')
  FROM information_schema.table_privileges WHERE table_schema = 'public' AND grantee = 'PUBLIC'
  UNION ALL
  SELECT 4, 'Newest PCs linked to shops', 'INFO',
    coalesce(string_agg(line, '; '), 'None') || '. Check that you recognise them.'
  FROM (SELECT s.name || ' / ' || coalesce(a."deviceName", 'older app') || ', added ' || a."createdAt"::date || ', last seen ' || a."lastSeenAt"::date AS line
    FROM "Agent" a JOIN "Shop" s ON s.id = a."shopId" ORDER BY a."createdAt" DESC LIMIT 10) newest
  UNION ALL
  SELECT 5, 'Unpaid orders that reached a printer', CASE WHEN count(*) = 0 THEN 'OK' ELSE 'LOOK' END,
    count(*) || coalesce(', from ' || min("createdAt")::date || ' to ' || max("createdAt")::date, '') || '. Your own early test orders can appear here.'
  FROM "Order" WHERE status IN ('AWAITING_APPROVAL', 'PAID_QUEUED', 'PRINTING', 'PRINTED') AND "paidAt" IS NULL
    AND "paymentReference" IS NULL AND settings->>'trialPrint' IS DISTINCT FROM 'true'
  UNION ALL
  SELECT 6, 'Shop prices', CASE WHEN count(*) = 0 THEN 'OK' ELSE 'LOOK' END,
    coalesce('Zero, negative, huge or duplicate prices: ' || string_agg(DISTINCT name, ', '), 'All valid')
  FROM (SELECT s.name FROM "ShopPricingTier" t JOIN "Shop" s ON s.id = t."shopId" WHERE NOT (t."pricePerPage" > 0 AND t."pricePerPage" <= 1000)
    UNION ALL
    SELECT s.name FROM "ShopPricingTier" t JOIN "Shop" s ON s.id = t."shopId" WHERE t."minPages" <= 1 GROUP BY s.id, s.name, t.mode HAVING count(*) > 1) bad
  UNION ALL
  SELECT 7, 'Payout totals', CASE WHEN count(*) = 0 THEN 'OK' ELSE 'LOOK' END, count(*) || ' payouts do not match the orders inside them'
  FROM "ShopPayout" p WHERE p."amountPaise" <> (SELECT coalesce(sum(i."amountPaise"), 0) FROM "ShopPayoutItem" i WHERE i."payoutId" = p.id)
  UNION ALL
  SELECT 8, 'Customer files past their deletion time', CASE WHEN count(*) = 0 THEN 'OK' ELSE 'LOOK' END,
    count(*) FILTER (WHERE location LIKE 'r2:%') || ' in Cloudflare, ' || count(*) FILTER (WHERE location LIKE 'blob:%') || ' in Vercel, '
      || count(*) FILTER (WHERE location LIKE 'http%') || ' in Cloudinary' || coalesce('. Oldest: ' || min("expiresAt")::date, '')
  FROM (SELECT coalesce("cloudinaryUrl", "convertedPdfUrl") AS location, "expiresAt" FROM "File") f
  WHERE location IS NOT NULL AND "expiresAt" < timezone('UTC', now()) - interval '1 day'
  UNION ALL
  SELECT 9, 'Hourly cleanup job', CASE WHEN stuck + counters + logs = 0 THEN 'OK' ELSE 'LOOK' END,
    CASE WHEN stuck + counters + logs = 0 THEN 'Running' ELSE 'Not keeping up: ' || stuck || ' stuck prints, ' || counters || ' old sign-in counters, ' || logs || ' old log entries' END
  FROM (SELECT (SELECT count(*) FROM "Order" WHERE status = 'PRINTING' AND "updatedAt" < timezone('UTC', now()) - interval '26 hours') AS stuck,
    (SELECT count(*) FROM "AgentLoginAttempt" WHERE "windowStart" < timezone('UTC', now()) - interval '26 hours') AS counters,
    (SELECT count(*) FROM "AgentDiagnostic" WHERE "receivedAt" < timezone('UTC', now()) - interval '15 days') AS logs) job
  UNION ALL
  SELECT 10, 'Database size', CASE WHEN pg_database_size(current_database()) > 800000000 THEN 'LOOK' ELSE 'OK' END,
    pg_size_pretty(pg_database_size(current_database())) || '. Neon''s free plan stops saving at 1 GB.'
  UNION ALL
  SELECT 11, 'Awake without a break since', 'INFO',
    to_char(pg_postmaster_start_time() AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY HH24:MI') || ' IST. Neon''s free plan allows 100 compute hours a month, about 17 days nonstop.'
  UNION ALL
  SELECT 12, 'Shops and orders', 'INFO', (SELECT count(*) FROM "Shop") || ' shops, ' || (SELECT count(*) FROM "Order") || ' orders, '
    || (SELECT count(*) FROM "Order" WHERE "paymentEnvironment" = 'PRODUCTION') || ' live payments'
  UNION ALL
  SELECT 13, 'Traffic from shop PCs', CASE WHEN count(*) > 15 THEN 'LOOK' ELSE 'OK' END,
    count(*) || ' PCs seen in the last day, up to about ' || count(*) * 4300 || ' requests a day. Cloudflare''s free plan stops at 100000.'
  FROM "Agent" WHERE "lastSeenAt" > timezone('UTC', now()) - interval '1 day'
) report ORDER BY result = 'LOOK' DESC, n;
