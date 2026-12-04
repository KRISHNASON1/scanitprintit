import { notFound, redirect } from 'next/navigation';
import { prisma } from '@/lib/prisma';
import { adminShopStats } from '@/lib/admin-shop-stats';
import { getPlatformAdmin } from '@/lib/admin-session';
import ShopDetailUI from '@/components/ShopDetailUI';
import { AdminFrame } from '@/components/AdminFinanceShared';
import { agentIsOnline } from '@/lib/agent-presence';
import { payoutWindow } from '@/lib/shop-finance';
import { trialAccessSelect, trialState } from '@/lib/shop-trial';

export const dynamic = 'force-dynamic';

export default async function ShopDetailPage({ params, searchParams }: {
  params: Promise<{ shopId: string }>; searchParams: Promise<{ day?: string; section?: string }>;
}) {
  if (!await getPlatformAdmin()) redirect('/admin/sign-in');
  const { shopId } = await params;
  const shop = await prisma.shop.findUnique({
    where: { id: shopId },
    include: {
      user: { select: { username: true } },
      agents: { orderBy: { lastSeenAt: 'desc' }, select: { id: true, status: true, lastSeenAt: true, selectedPrinter: true } },
      pricingTiers: true,
      trial: { select: trialAccessSelect },
      _count: { select: { orders: true } },
    },
  });
  if (!shop) notFound();
  const { recentOrders, ...stats } = await adminShopStats(shopId);
  const query = await searchParams;
  const day = payoutWindow(query.day).day;
  const trial = trialState(shop.trial);
  const section = shop.trial && (query.section === 'trials' || !shop.trial.convertedAt) ? 'trials' : 'shops';
  const online = shop.agents.some(agent => agentIsOnline(agent));
  return <AdminFrame section={section} day={day}>
    <ShopDetailUI shop={shop} stats={stats} recentOrders={recentOrders} day={day} online={online}
      section={section} trial={shop.trial && trial ? { state: trial, endsAt: shop.trial.endsAt } : null} />
  </AdminFrame>;
}
