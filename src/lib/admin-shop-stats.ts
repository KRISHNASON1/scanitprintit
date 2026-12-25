import { Prisma } from '@prisma/client';
import { livePayment } from './admin-finance';
import { prisma } from './prisma';
import { indiaDay, indiaMidnight } from './shop-finance';

export const verifiedLiveOrders: Prisma.OrderWhereInput = {
  paidAt: { not: null }, paymentEnvironment: 'PRODUCTION', paymentIsTest: false, status: { not: 'SIMULATED_PRINTED' },
};

export async function adminShopTotals(shopId: string) {
  const today = indiaDay();
  const paidToday = Prisma.sql`${livePayment} AND o."paidAt" >= ${indiaMidnight(today)!}`;
  const paidThisMonth = Prisma.sql`${livePayment} AND o."paidAt" >= ${indiaMidnight(today.slice(0, 7) + '-01')!}`;
  const [totals] = await prisma.$queryRaw<{
    todayOrders: number; todayRevenue: number; monthOrders: number; monthRevenue: number;
    allTimeOrders: number; allTimeRevenue: number; colorOrders: number; printedPages: number;
  }[]>`
    SELECT count(*) FILTER (WHERE ${paidToday})::int AS "todayOrders",
      coalesce(sum(o."totalAmount") FILTER (WHERE ${paidToday}), 0)::double precision AS "todayRevenue",
      count(*) FILTER (WHERE ${paidThisMonth})::int AS "monthOrders",
      coalesce(sum(o."totalAmount") FILTER (WHERE ${paidThisMonth}), 0)::double precision AS "monthRevenue",
      count(*) FILTER (WHERE ${livePayment})::int AS "allTimeOrders",
      coalesce(sum(o."totalAmount") FILTER (WHERE ${livePayment}), 0)::double precision AS "allTimeRevenue",
      count(*) FILTER (WHERE ${livePayment} AND o.settings->>'mode' = 'COLOR')::int AS "colorOrders",
      coalesce(sum(o."pageCount") FILTER (WHERE o.status = 'PRINTED' AND o."paymentIsTest" IS DISTINCT FROM TRUE), 0)::double precision AS "printedPages"
    FROM "Order" o WHERE o."shopId" = ${shopId}
  `;
  return {
    today: { revenue: totals.todayRevenue, orders: totals.todayOrders },
    month: { revenue: totals.monthRevenue, orders: totals.monthOrders },
    allTime: { revenue: totals.allTimeRevenue, orders: totals.allTimeOrders, pages: totals.printedPages },
    bwOrders: totals.allTimeOrders - totals.colorOrders, colorOrders: totals.colorOrders,
  };
}

export async function adminShopStats(shopId: string) {
  const [totals, recentOrders] = await Promise.all([
    adminShopTotals(shopId),
    prisma.order.findMany({
      where: { shopId }, orderBy: { createdAt: 'desc' }, take: 20,
      select: { id: true, orderNumber: true, customerName: true, totalAmount: true, pageCount: true, status: true, createdAt: true, settings: true },
    }),
  ]);
  return { ...totals, recentOrders };
}
