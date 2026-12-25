import { notFound, redirect } from 'next/navigation';
import { prisma } from '@/lib/prisma';
import { adminShopTotals } from '@/lib/admin-shop-stats';
import { getPlatformAdmin } from '@/lib/admin-session';
import { shopOrderHistory } from '@/lib/admin-finance';
import AdminOrderHistory from '@/components/AdminOrderHistory';
import { AdminHashScroll } from '@/components/AdminApp';
import ShopDetailUI from '@/components/ShopDetailUI';
import { AdminFrame } from '@/components/AdminFinanceShared';
import { agentIsOnline } from '@/lib/agent-presence';
import { payoutWindow } from '@/lib/shop-finance';
import { trialAccessSelect, trialState } from '@/lib/shop-trial';

export const dynamic = 'force-dynamic';

export default async function ShopDetailPage({ params, searchParams }: {
  params: Promise<{ shopId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [admin, { shopId }, query] = await Promise.all([getPlatformAdmin(), params, searchParams]);
  if (!admin) redirect('/admin/sign-in');
  const window = payoutWindow(query.day);
  const [shop, stats, history] = await Promise.all([
    prisma.shop.findUnique({
      where: { id: shopId },
      include: {
        user: { select: { username: true } },
        agents: { orderBy: { lastSeenAt: 'desc' }, select: { id: true, status: true, lastSeenAt: true, selectedPrinter: true } },
        pricingTiers: true,
        trial: { select: trialAccessSelect },
        _count: { select: { orders: true } },
      },
    }),
    adminShopTotals(shopId),
    shopOrderHistory(shopId, window, query),
  ]);
  if (!shop) notFound();
  const { day } = window;
  const trial = trialState(shop.trial);
  const section = shop.trial && (query.section === 'trials' || !shop.trial.convertedAt) ? 'trials' : 'shops';
  const online = shop.agents.some(agent => agentIsOnline(agent));
  return <AdminFrame section={section} day={day}>
    <AdminHashScroll key={JSON.stringify([shopId, day, history.filter, history.page])} />
    <ShopDetailUI shop={shop} stats={stats} day={day} online={online}
      section={section} trial={shop.trial && trial ? { state: trial, endsAt: shop.trial.endsAt } : null}>
      <AdminOrderHistory shopId={shopId} shopName={shop.name} day={day} section={section} history={history} />
    </ShopDetailUI>
  </AdminFrame>;
}
