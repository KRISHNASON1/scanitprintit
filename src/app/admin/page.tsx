import { redirect } from 'next/navigation';
import PlatformAdminUI from '@/components/PlatformAdminUI';
import AdminTrials from '@/components/AdminTrials';
import { getPlatformAdmin } from '@/lib/admin-session';
import { emptyFinanceStats, orderFinanceStats } from '@/lib/admin-finance';
import { prisma } from '@/lib/prisma';
import { billingState, indiaDay, DAY_MS, payoutWindow } from '@/lib/shop-finance';
import { agentIsOnline } from '@/lib/agent-presence';
import { formatIndiaTime } from '@/components/AdminFinanceShared';

export const dynamic = 'force-dynamic';

export default async function PlatformAdminPage({ searchParams }: {
  searchParams: Promise<{ day?: string; view?: string; q?: string; filter?: string }>;
}) {
  const admin = await getPlatformAdmin();
  if (!admin) redirect('/admin/sign-in');
  const query = await searchParams;
  const now = new Date();
  const window = payoutWindow(query.day, now);
  const search = typeof query.q === 'string' ? query.q.slice(0, 120) : '';
  const filter = typeof query.filter === 'string' ? query.filter : '';
  if (query.view === 'subscriptions' && filter === 'trials') {
    redirect('/admin?' + new URLSearchParams({ view: 'trials', day: window.day, q: search }));
  }
  if (query.view === 'trials') {
    return <AdminTrials day={window.day} now={now} search={search} filter={filter} />;
  }
  const view = query.view === 'subscriptions' || query.view === 'shops' ? query.view : 'payouts';
  const [shops, orderStats, payouts, subscriptionTotal, settlements] = await Promise.all([
    prisma.shop.findMany({
      where: view === 'payouts' ? undefined : { OR: [{ trial: null }, { trial: { convertedAt: { not: null } } }] },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true, name: true, slug: true, status: true, isTestShop: true, createdAt: true, billingPlan: true, billingDueAt: true,
        payoutPhone: view === 'payouts',
        trial: { select: { convertedAt: true, phone: view === 'payouts' } },
        agents: { orderBy: { lastSeenAt: 'desc' }, select: { status: true, lastSeenAt: true } }, user: { select: { username: true } },
      },
    }),
    orderFinanceStats(window, now),
    prisma.shopPayout.groupBy({ by: ['shopId', 'status'], where: { status: { not: 'VOID' } }, _sum: { amountPaise: true } }),
    view === 'subscriptions' ? prisma.shopBillingEntry.aggregate({ _sum: { amountPaise: true } }) : null,
    view === 'payouts' ? prisma.shopPayout.findMany({
      where: { OR: [{ status: 'PREPARED' }, { status: 'PAID', throughDate: window.start }] },
      select: { shopId: true, id: true, status: true, throughDate: true, transferredAt: true,
        amountPaise: true, transferReference: true, _count: { select: { items: true } } },
      orderBy: { createdAt: 'desc' },
    }) : [],
  ]);
  const statsByShop = new Map(orderStats.map(stats => [stats.shopId, stats]));
  const payoutByStatus = new Map(payouts.map(row => [row.shopId + row.status, row._sum.amountPaise ?? 0]));
  const settlementsByShop = new Map<string, (typeof settlements)[number][]>();
  for (const settlement of settlements) {
    const entries = settlementsByShop.get(settlement.shopId);
    if (entries) entries.push(settlement);
    else settlementsByShop.set(settlement.shopId, [settlement]);
  }
  const rows = shops.map(shop => ({
    id: shop.id, name: shop.name, slug: shop.slug, status: shop.status, isTestShop: shop.isTestShop,
    onboarded: indiaDay(shop.trial?.convertedAt ?? shop.createdAt), plan: shop.billingPlan, due: shop.billingDueAt && indiaDay(shop.billingDueAt),
    billingState: billingState(shop.billingPlan, shop.billingDueAt, now), owner: shop.user?.username ?? '—',
    online: shop.agents.some(agent => agentIsOnline(agent, +now)),
    lastSeen: shop.agents[0] ? formatIndiaTime(shop.agents[0].lastSeenAt) : null,
    preparedPaise: payoutByStatus.get(shop.id + 'PREPARED') ?? 0,
    paidOutPaise: payoutByStatus.get(shop.id + 'PAID') ?? 0,
    payoutPhone: shop.payoutPhone ?? shop.trial?.phone ?? null,
    settlements: settlementsByShop.get(shop.id) ?? [],
    stats: statsByShop.get(shop.id) ?? emptyFinanceStats,
  }));
  return <PlatformAdminUI shops={rows}
    day={window.day} maxDay={window.yesterday} today={indiaDay(now)} sevenDays={indiaDay(+now + 7 * DAY_MS)}
    search={search}
    filter={filter}
    subscriptionTotal={subscriptionTotal?._sum.amountPaise ?? 0}
    view={view} />;
}
