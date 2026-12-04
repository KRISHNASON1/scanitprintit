import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { verifiedLiveOrders } from '@/lib/admin-shop-stats';
import { getPlatformAdmin } from '@/lib/admin-session';
import { AGENT_ONLINE_MS } from '@/lib/agent-presence';

export async function GET() {
  if (!await getPlatformAdmin()) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const [totalShops, activeShops, captured, agentsOnline] = await Promise.all([
    prisma.shop.count(),
    prisma.shop.count({ where: { status: 'ACTIVE' } }),
    prisma.order.aggregate({ where: verifiedLiveOrders, _sum: { totalAmount: true }, _count: true }),
    prisma.agent.count({ where: { status: 'ONLINE', lastSeenAt: { gte: new Date(Date.now() - AGENT_ONLINE_MS) } } }),
  ]);
  return NextResponse.json({
    success: true, totalShops, activeShops, agentsOnline,
    totalRevenue: captured._sum.totalAmount ?? 0, totalOrders: captured._count,
  });
}
