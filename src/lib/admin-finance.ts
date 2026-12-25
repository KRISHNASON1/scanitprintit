import { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { DAY_MS, payoutWindow } from './shop-finance';

export const PAYOUT_BATCH_SIZE = 250;
export const HISTORY_PAGE_SIZE = 30;
export const PENDING_STATUSES = ['AWAITING_APPROVAL', 'PAID_QUEUED', 'PRINTING', 'NEEDS_ATTENTION'] as const;

export const livePayment = Prisma.sql`o."paidAt" IS NOT NULL AND o."paymentEnvironment" = 'PRODUCTION' AND o."paymentIsTest" = FALSE AND o.status <> 'SIMULATED_PRINTED'`;
const orderPaise = Prisma.sql`round(o."totalAmount"::numeric * 100)`;
const shopPaise = Prisma.sql`round(least(o."printSubtotal", o."totalAmount")::numeric * 100)`;
const matchingRefunds = Prisma.sql`r."orderId" = o.id AND (r."paymentReference" IS NULL OR o."paidAt" IS NULL OR r."paymentReference" = o."paymentReference")`;
const legacyPayment = Prisma.sql`o."paidAt" IS NULL AND (o."paymentReference" IS NOT NULL OR
  (o."cashfreeOrderId" IS NOT NULL AND o.status NOT IN ('DRAFT', 'AWAITING_PAYMENT', 'EXPIRED')))`;

// A print earns its share on completion, or on capture if payment was verified later.
// Old PRINTED rows may predate printedAt. All timestamps in these tables are UTC.
const earnedAt = Prisma.sql`greatest(o."printedAt", o."paidAt")`;
function earned(end: Date) {
  return Prisma.sql`${livePayment} AND o.status = 'PRINTED' AND nullif(trim(o."paymentReference"), '') IS NOT NULL
    AND ${earnedAt} < ${end} AND ${earnedAt} <= (statement_timestamp() AT TIME ZONE 'UTC')
    AND ${shopPaise} BETWEEN 1 AND 2147483647
    AND NOT EXISTS (SELECT 1 FROM "Shop" s WHERE s.id = o."shopId" AND s."isTestShop")
    AND NOT EXISTS (SELECT 1 FROM "OrderRefund" r WHERE ${matchingRefunds})`;
}

const unallocated = Prisma.sql`NOT EXISTS (
  SELECT 1 FROM "ShopPayoutItem" i JOIN "ShopPayout" p ON p.id = i."payoutId"
  WHERE i."orderId" = o.id AND p.status <> 'VOID'
)`;

type Stats = {
  orders: number; liveOrders: number; printedPages: number; pending: number; reviewCount: number;
  grossPaise: number; dayPaise: number; dayOrders: number; rollingPaise: number;
  eligiblePaise: number; eligibleCount: number; refundCount: number;
  dayEligiblePaise: number; dayEligibleCount: number;
  dayEarnedPaise: number; outstandingPaise: number; dayOutstandingPaise: number;
  reservedPaise: number; reservedCount: number;
};
export const emptyFinanceStats: Stats = {
  orders: 0, liveOrders: 0, printedPages: 0, pending: 0, reviewCount: 0,
  grossPaise: 0, dayPaise: 0, dayOrders: 0, rollingPaise: 0, eligiblePaise: 0,
  eligibleCount: 0, refundCount: 0,
  dayEligiblePaise: 0, dayEligibleCount: 0,
  dayEarnedPaise: 0, outstandingPaise: 0, dayOutstandingPaise: 0, reservedPaise: 0, reservedCount: 0,
};

const activityTotals = Prisma.sql`count(*)::int AS orders,
  count(*) FILTER (WHERE ${livePayment})::int AS "liveOrders",
  coalesce(sum(o."pageCount") FILTER (WHERE o.status = 'PRINTED' AND o."paymentIsTest" IS DISTINCT FROM TRUE), 0)::double precision AS "printedPages",
  count(*) FILTER (WHERE o.status IN ('AWAITING_APPROVAL', 'PAID_QUEUED', 'PRINTING', 'NEEDS_ATTENTION'))::int AS pending,
  coalesce(sum(${orderPaise}) FILTER (WHERE ${livePayment}), 0)::double precision AS "grossPaise"`;

export function orderActivityStats() {
  return prisma.$queryRaw<(Pick<Stats, 'orders' | 'liveOrders' | 'printedPages' | 'pending' | 'grossPaise'> & { shopId: string })[]>`
    SELECT o."shopId", ${activityTotals}
    FROM "Order" o
    GROUP BY o."shopId"
  `;
}

export async function orderFinanceStats(window: ReturnType<typeof payoutWindow>, now: Date, shopId?: string,
  client: Pick<Prisma.TransactionClient, '$queryRaw'> = prisma) {
  const onDay = Prisma.sql`${livePayment} AND o."paidAt" >= ${window.start} AND o."paidAt" < ${window.end}`;
  const rolling = Prisma.sql`${livePayment} AND o."paidAt" >= ${new Date(+now - DAY_MS)} AND o."paidAt" <= ${now}`;
  return client.$queryRaw<(Stats & { shopId: string })[]>`
    WITH ledger AS MATERIALIZED (
      SELECT o."shopId", o.status, o."pageCount", o."paidAt", o."paymentEnvironment", o."paymentIsTest",
        o."paymentReference", o."cashfreeOrderId", o."totalAmount", ${shopPaise} AS share,
        ${earnedAt} >= ${window.start} AS on_day, ${earned(window.end)} AS earned,
        EXISTS (SELECT 1 FROM "OrderRefund" r WHERE ${matchingRefunds}) AS refunded,
        batch.status AS settlement, batch.reserved
      FROM "Order" o
      LEFT JOIN (
        SELECT i."orderId", p.status, i."amountPaise" AS reserved
        FROM "ShopPayoutItem" i JOIN "ShopPayout" p ON p.id = i."payoutId" WHERE p.status <> 'VOID'
      ) batch ON batch."orderId" = o.id
      ${shopId ? Prisma.sql`WHERE o."shopId" = ${shopId}` : Prisma.empty}
    )
    SELECT o."shopId", ${activityTotals},
      count(*) FILTER (WHERE ${legacyPayment})::int AS "reviewCount",
      coalesce(sum(${orderPaise}) FILTER (WHERE ${onDay}), 0)::double precision AS "dayPaise",
      count(*) FILTER (WHERE ${onDay})::int AS "dayOrders",
      coalesce(sum(${orderPaise}) FILTER (WHERE ${rolling}), 0)::double precision AS "rollingPaise",
      coalesce(sum(share) FILTER (WHERE earned AND settlement IS NULL), 0)::double precision AS "eligiblePaise",
      count(*) FILTER (WHERE earned AND settlement IS NULL)::int AS "eligibleCount",
      coalesce(sum(share) FILTER (WHERE earned AND settlement IS NULL AND on_day), 0)::double precision AS "dayEligiblePaise",
      count(*) FILTER (WHERE earned AND settlement IS NULL AND on_day)::int AS "dayEligibleCount",
      coalesce(sum(share) FILTER (WHERE earned AND on_day), 0)::double precision AS "dayEarnedPaise",
      coalesce(sum(share) FILTER (WHERE earned AND settlement IS DISTINCT FROM 'PAID'), 0)::double precision AS "outstandingPaise",
      coalesce(sum(share) FILTER (WHERE earned AND on_day AND settlement IS DISTINCT FROM 'PAID'), 0)::double precision AS "dayOutstandingPaise",
      coalesce(sum(share) FILTER (WHERE earned AND settlement = 'PREPARED' AND share = reserved), 0)::double precision AS "reservedPaise",
      count(*) FILTER (WHERE earned AND settlement = 'PREPARED' AND share = reserved)::int AS "reservedCount",
      count(*) FILTER (WHERE refunded)::int AS "refundCount"
    FROM ledger o
    GROUP BY o."shopId"
  `;
}

export function payoutOrders(client: Pick<Prisma.TransactionClient, '$queryRaw'>, shopId: string, end: Date, limit: number, start?: Date, lock = false) {
  return client.$queryRaw<{ id: string; orderNumber: string; paidAt: Date; amountPaise: number; pageCount: number }[]>`
    SELECT o.id, o."orderNumber", o."paidAt", ${shopPaise}::int AS "amountPaise", o."pageCount"
    FROM "Order" o
    WHERE o."shopId" = ${shopId} AND ${earned(end)} AND ${unallocated}
      ${start ? Prisma.sql`AND ${earnedAt} >= ${start}` : Prisma.empty}
    ORDER BY o."paidAt", o.id
    LIMIT ${limit} ${lock ? Prisma.sql`FOR UPDATE OF o` : Prisma.empty}
  `;
}

// Refund webhooks lock Order too. Read refunds in a fresh statement AFTER acquiring
// the locks, so a refund committed while we were waiting can't slip past the check.
export async function payoutStillValid(tx: Prisma.TransactionClient, shopId: string,
  payout: { id: string; throughDate: Date; amountPaise: number; _count: { items: number } }) {
  const end = new Date(+payout.throughDate + DAY_MS);
  await tx.$queryRaw`SELECT o.id FROM "Order" o JOIN "ShopPayoutItem" i ON i."orderId" = o.id
    WHERE i."payoutId" = ${payout.id} ORDER BY o.id FOR UPDATE OF o`;
  const [verified] = await tx.$queryRaw<{ items: number; amount: number }[]>`
    SELECT count(*)::int AS items, coalesce(sum(i."amountPaise"),0)::double precision AS amount
    FROM "ShopPayoutItem" i JOIN "Order" o ON o.id = i."orderId"
    WHERE i."payoutId" = ${payout.id} AND o."shopId" = ${shopId} AND ${earned(end)}
      AND ${shopPaise} = i."amountPaise"
      AND NOT EXISTS (SELECT 1 FROM "ShopPayoutItem" other JOIN "ShopPayout" p ON p.id = other."payoutId"
        WHERE other."orderId" = o.id AND other."payoutId" <> i."payoutId" AND p.status <> 'VOID')
  `;
  return verified.items > 0 && verified.items === payout._count.items && verified.amount === payout.amountPaise;
}

type HistoryOrder = {
  id: string; orderNumber: string; status: string; createdAt: Date; paidAt: Date | null; printedAt: Date | null;
  customerName: string | null; pageCount: number; mode: string | null; trialPrint: boolean;
  totalPaise: number; refundPaise: number; paymentReference: string | null; cashfreeOrderId: string | null;
  testPayment: boolean; needsReview: boolean; payoutStatus: string | null;
};

export function paymentStatus(order: HistoryOrder) {
  if (order.refundPaise > 0) return order.refundPaise >= order.totalPaise ? 'Refunded' : 'Partially refunded';
  if (order.status === 'CANCELLED_REFUNDED') return 'Refunded';
  if (order.paidAt) return order.testPayment ? 'Test payment' : 'Paid';
  if (order.needsReview) return 'Needs verification';
  if (order.trialPrint) return 'Free trial';
  return order.status === 'AWAITING_PAYMENT' ? 'Pending' : 'Unpaid';
}

function readOrders(shopId: string, condition: Prisma.Sql, limit: number, skip = 0) {
  return prisma.$queryRaw<HistoryOrder[]>`
    SELECT o.id, o."orderNumber", o.status, o."createdAt", o."paidAt", o."printedAt", o."paymentReference", o."cashfreeOrderId",
      o."customerName", o."pageCount", o.settings->>'mode' AS mode,
      (o.settings->>'trialPrint') IS NOT DISTINCT FROM 'true' AS "trialPrint",
      (o."paymentIsTest" IS TRUE OR o."paymentEnvironment" IS NOT DISTINCT FROM 'SANDBOX' OR o.status = 'SIMULATED_PRINTED') AS "testPayment",
      (${legacyPayment}) AS "needsReview", ${orderPaise}::double precision AS "totalPaise",
      coalesce((SELECT sum(r."amountPaise") FROM "OrderRefund" r WHERE ${matchingRefunds}), 0)::double precision AS "refundPaise",
      (SELECT p.status FROM "ShopPayoutItem" i JOIN "ShopPayout" p ON p.id = i."payoutId"
       WHERE i."orderId" = o.id AND p."shopId" = o."shopId" AND p.status <> 'VOID' LIMIT 1) AS "payoutStatus"
    FROM "Order" o WHERE o."shopId" = ${shopId} ${condition}
    ORDER BY o."createdAt" DESC, o.id DESC
    LIMIT ${limit} OFFSET ${skip}
  `;
}

export async function shopOrderHistory(shopId: string, window: ReturnType<typeof payoutWindow>,
  query: { orders?: unknown; page?: unknown }) {
  const page = typeof query.page === 'string' && /^[1-9]\d*$/.test(query.page) ? Math.min(100_000, Number(query.page)) : 1;
  const filter = query.orders === 'day' || query.orders === 'review' ? query.orders : 'all';
  const condition = filter === 'day' ? Prisma.sql`AND ${livePayment} AND o."paidAt" >= ${window.start} AND o."paidAt" < ${window.end}`
    : filter === 'review' ? Prisma.sql`AND (${legacyPayment} OR EXISTS (SELECT 1 FROM "OrderRefund" r WHERE ${matchingRefunds}))`
    : Prisma.empty;
  const rows = await readOrders(shopId, condition, HISTORY_PAGE_SIZE + 1, (page - 1) * HISTORY_PAGE_SIZE);
  return { filter, page, orders: rows.slice(0, HISTORY_PAGE_SIZE), hasNext: rows.length > HISTORY_PAGE_SIZE };
}

// Page on immutable keys so a payment update cannot move an order between export batches.
export async function* shopOrderExport(shopId: string) {
  const batchSize = 500;
  let condition = Prisma.empty;
  while (true) {
    const rows = await readOrders(shopId, condition, batchSize);
    if (rows.length) yield rows;
    if (rows.length < batchSize) return;
    const last = rows[rows.length - 1];
    condition = Prisma.sql`AND (o."createdAt", o.id) < (${last.createdAt}, ${last.id})`;
  }
}
