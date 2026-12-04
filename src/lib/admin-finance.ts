import { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { DAY_MS, payoutWindow } from './shop-finance';

export const PAYOUT_BATCH_SIZE = 250;
export const HISTORY_PAGE_SIZE = 30;
export const PENDING_STATUSES = ['AWAITING_APPROVAL', 'PAID_QUEUED', 'PRINTING', 'NEEDS_ATTENTION'] as const;

const livePayment = Prisma.sql`o."paidAt" IS NOT NULL AND o."paymentEnvironment" = 'PRODUCTION' AND o."paymentIsTest" = FALSE AND o.status <> 'SIMULATED_PRINTED'`;
const orderPaise = Prisma.sql`round(o."totalAmount"::numeric * 100)`;
const shopPaise = Prisma.sql`round(least(o."printSubtotal", o."totalAmount")::numeric * 100)`;
const matchingRefunds = Prisma.sql`r."orderId" = o.id AND (r."paymentReference" IS NULL OR o."paidAt" IS NULL OR r."paymentReference" = o."paymentReference")`;
const legacyPayment = Prisma.sql`o."paidAt" IS NULL AND (o."paymentReference" IS NOT NULL OR
  (o."cashfreeOrderId" IS NOT NULL AND o.status NOT IN ('DRAFT', 'AWAITING_PAYMENT', 'EXPIRED')))`;

function eligible(end: Date) {
  return Prisma.sql`${livePayment} AND o."paidAt" < ${end} AND o.status = 'PRINTED' AND ${shopPaise} > 0
    AND NOT EXISTS (SELECT 1 FROM "OrderRefund" r WHERE ${matchingRefunds})
    AND NOT EXISTS (
      SELECT 1 FROM "ShopPayoutItem" i JOIN "ShopPayout" p ON p.id = i."payoutId"
      WHERE i."orderId" = o.id AND p.status <> 'VOID'
    )`;
}

type Stats = {
  orders: number; liveOrders: number; printedPages: number; pending: number; reviewCount: number;
  grossPaise: number; dayPaise: number; dayOrders: number; rollingPaise: number;
  eligiblePaise: number; eligibleCount: number; refundCount: number;
  dayEligiblePaise: number; dayEligibleCount: number;
};
export const emptyFinanceStats: Stats = {
  orders: 0, liveOrders: 0, printedPages: 0, pending: 0, reviewCount: 0,
  grossPaise: 0, dayPaise: 0, dayOrders: 0, rollingPaise: 0, eligiblePaise: 0,
  eligibleCount: 0, refundCount: 0,
  dayEligiblePaise: 0, dayEligibleCount: 0,
};

export async function orderFinanceStats(window: ReturnType<typeof payoutWindow>, now: Date, shopId?: string) {
  const onDay = Prisma.sql`${livePayment} AND o."paidAt" >= ${window.start} AND o."paidAt" < ${window.end}`;
  const rolling = Prisma.sql`${livePayment} AND o."paidAt" >= ${new Date(+now - DAY_MS)} AND o."paidAt" <= ${now}`;
  const eligibleThroughDay = eligible(window.end);
  const eligibleOnDay = Prisma.sql`${eligibleThroughDay} AND o."paidAt" >= ${window.start}`;
  return prisma.$queryRaw<(Stats & { shopId: string })[]>`
    SELECT o."shopId", count(*)::int AS orders,
      count(*) FILTER (WHERE ${livePayment})::int AS "liveOrders",
      coalesce(sum(o."pageCount") FILTER (WHERE o.status = 'PRINTED' AND o."paymentIsTest" IS DISTINCT FROM TRUE), 0)::double precision AS "printedPages",
      count(*) FILTER (WHERE o.status IN ('AWAITING_APPROVAL', 'PAID_QUEUED', 'PRINTING', 'NEEDS_ATTENTION'))::int AS pending,
      count(*) FILTER (WHERE ${legacyPayment})::int AS "reviewCount",
      coalesce(sum(${orderPaise}) FILTER (WHERE ${livePayment}), 0)::double precision AS "grossPaise",
      coalesce(sum(${orderPaise}) FILTER (WHERE ${onDay}), 0)::double precision AS "dayPaise",
      count(*) FILTER (WHERE ${onDay})::int AS "dayOrders",
      coalesce(sum(${orderPaise}) FILTER (WHERE ${rolling}), 0)::double precision AS "rollingPaise",
      coalesce(sum(${shopPaise}) FILTER (WHERE ${eligibleThroughDay}), 0)::double precision AS "eligiblePaise",
      count(*) FILTER (WHERE ${eligibleThroughDay})::int AS "eligibleCount",
      coalesce(sum(${shopPaise}) FILTER (WHERE ${eligibleOnDay}), 0)::double precision AS "dayEligiblePaise",
      count(*) FILTER (WHERE ${eligibleOnDay})::int AS "dayEligibleCount",
      count(*) FILTER (WHERE EXISTS (SELECT 1 FROM "OrderRefund" r WHERE ${matchingRefunds}))::int AS "refundCount"
    FROM "Order" o
    ${shopId ? Prisma.sql`WHERE o."shopId" = ${shopId}` : Prisma.empty}
    GROUP BY o."shopId"
  `;
}

export function payoutOrders(client: Pick<Prisma.TransactionClient, '$queryRaw'>, shopId: string, end: Date, limit: number, start?: Date) {
  return client.$queryRaw<{ id: string; orderNumber: string; paidAt: Date; amountPaise: number; pageCount: number }[]>`
    SELECT o.id, o."orderNumber", o."paidAt", ${shopPaise}::int AS "amountPaise", o."pageCount"
    FROM "Order" o
    WHERE o."shopId" = ${shopId} AND ${eligible(end)}
      ${start ? Prisma.sql`AND o."paidAt" >= ${start}` : Prisma.empty}
    ORDER BY o."paidAt", o.id
    LIMIT ${limit}
  `;
}

export async function shopOrderHistory(shopId: string, filter: string, start: Date, end: Date, skip: number) {
  const condition = filter === 'day' ? Prisma.sql`AND ${livePayment} AND o."paidAt" >= ${start} AND o."paidAt" < ${end}`
    : filter === 'review' ? Prisma.sql`AND (${legacyPayment} OR EXISTS (SELECT 1 FROM "OrderRefund" r WHERE ${matchingRefunds}))`
    : Prisma.empty;
  return prisma.$queryRaw<{
    id: string; orderNumber: string; status: string; createdAt: Date; paidAt: Date | null; printedAt: Date | null;
    totalPaise: number; refundPaise: number; paymentReference: string | null; cashfreeOrderId: string | null;
    paymentEnvironment: string | null; paymentIsTest: boolean | null; payoutStatus: string | null;
  }[]>`
    SELECT o.id, o."orderNumber", o.status, o."createdAt", o."paidAt", o."printedAt", o."paymentReference", o."cashfreeOrderId",
      o."paymentEnvironment", o."paymentIsTest", ${orderPaise}::double precision AS "totalPaise",
      coalesce((SELECT sum(r."amountPaise") FROM "OrderRefund" r WHERE ${matchingRefunds}), 0)::double precision AS "refundPaise",
      (SELECT p.status FROM "ShopPayoutItem" i JOIN "ShopPayout" p ON p.id = i."payoutId"
       WHERE i."orderId" = o.id AND p.status <> 'VOID' LIMIT 1) AS "payoutStatus"
    FROM "Order" o WHERE o."shopId" = ${shopId} ${condition}
    ORDER BY coalesce(o."paidAt", o."createdAt") DESC, o.id DESC
    LIMIT ${HISTORY_PAGE_SIZE + 1} OFFSET ${skip}
  `;
}
