import type { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { indiaDay, indiaMidnight } from './shop-finance';

export const verifiedLiveOrders: Prisma.OrderWhereInput = {
  paidAt: { not: null }, paymentEnvironment: 'PRODUCTION', paymentIsTest: false, status: { not: 'SIMULATED_PRINTED' },
};

export async function adminShopStats(shopId: string) {
  const today = indiaDay();
  const where = { ...verifiedLiveOrders, shopId };
  const [todayAgg, monthAgg, allTimeAgg, recentOrders, colorOrders, printed] = await Promise.all([
    prisma.order.aggregate({ where: { ...where, paidAt: { gte: indiaMidnight(today)! } }, _sum: { totalAmount: true }, _count: true }),
    prisma.order.aggregate({ where: { ...where, paidAt: { gte: indiaMidnight(today.slice(0, 7) + '-01')! } }, _sum: { totalAmount: true }, _count: true }),
    prisma.order.aggregate({ where, _sum: { totalAmount: true }, _count: true }),
    prisma.order.findMany({
      where: { shopId }, orderBy: { createdAt: 'desc' }, take: 20,
      select: { id: true, orderNumber: true, customerName: true, totalAmount: true, pageCount: true, status: true, createdAt: true, settings: true },
    }),
    prisma.order.count({ where: { ...where, settings: { path: ['mode'], equals: 'COLOR' } } }),
    prisma.order.aggregate({ where: { shopId, status: 'PRINTED', OR: [{ paymentIsTest: false }, { paymentIsTest: null }] }, _sum: { pageCount: true } }),
  ]);
  return {
    today: { revenue: todayAgg._sum.totalAmount ?? 0, orders: todayAgg._count },
    month: { revenue: monthAgg._sum.totalAmount ?? 0, orders: monthAgg._count },
    allTime: { revenue: allTimeAgg._sum.totalAmount ?? 0, orders: allTimeAgg._count, pages: printed._sum.pageCount ?? 0 },
    bwOrders: allTimeAgg._count - colorOrders, colorOrders, recentOrders,
  };
}
