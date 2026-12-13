import { emptyFinanceStats, orderActivityStats, orderFinanceStats } from '@/lib/admin-finance';
import { agentIsOnline } from '@/lib/agent-presence';
import { decryptTrialPayout } from '@/lib/trial-payout';
import { prisma } from '@/lib/prisma';
import { billingState, indiaDay, type payoutWindow } from '@/lib/shop-finance';

export async function loadAdminRegister(view: 'payouts' | 'subscriptions' | 'shops', window: ReturnType<typeof payoutWindow>, now: Date) {
  const showPayouts = view === 'payouts';
  const showActivity = view === 'shops';
  const [shops, orderStats, paidPayouts, subscriptionTotal, settlements] = await Promise.all([
    prisma.shop.findMany({
      where: showPayouts ? undefined : { OR: [{ trial: null }, { trial: { convertedAt: { not: null } } }] },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true, name: true, slug: true, status: true, isTestShop: true, createdAt: true, billingPlan: true, billingDueAt: true,
        payoutPhone: showPayouts,
        trial: { select: { convertedAt: true, phone: showPayouts, payoutDetails: showPayouts, activationHash: showPayouts } },
        agents: showActivity ? { orderBy: { lastSeenAt: 'desc' }, select: { status: true, lastSeenAt: true } } : false,
        user: { select: { username: true } },
      },
    }),
    showPayouts ? orderFinanceStats(window, now) : showActivity ? orderActivityStats() : [],
    showPayouts ? prisma.shopPayout.groupBy({ by: ['shopId'], where: { status: 'PAID' }, _sum: { amountPaise: true } }) : [],
    view === 'subscriptions' ? prisma.shopBillingEntry.aggregate({ _sum: { amountPaise: true } }) : null,
    showPayouts ? prisma.shopPayout.findMany({
      where: { OR: [{ status: 'PREPARED' }, { status: 'PAID', throughDate: window.start }] },
      select: { shopId: true, id: true, status: true, throughDate: true, transferredAt: true, createdAt: true,
        amountPaise: true, transferReference: true, _count: { select: { items: true } } },
      orderBy: { createdAt: 'desc' },
    }) : [],
  ]);
  const statsByShop = new Map(orderStats.map(({ shopId, ...stats }) => [shopId, stats]));
  const paidByShop = new Map(paidPayouts.map(row => [row.shopId, row._sum.amountPaise ?? 0]));
  const settlementsByShop = new Map<string, (typeof settlements)[number][]>();
  for (const settlement of settlements) {
    const entries = settlementsByShop.get(settlement.shopId);
    if (entries) entries.push(settlement);
    else settlementsByShop.set(settlement.shopId, [settlement]);
  }
  const rows = shops.map(shop => {
    const destination = showPayouts && shop.trial?.payoutDetails
      ? decryptTrialPayout(shop.trial.payoutDetails, shop.trial.activationHash) : null;
    const batches = settlementsByShop.get(shop.id) ?? [];
    return {
      id: shop.id, name: shop.name, slug: shop.slug, status: shop.status, isTestShop: shop.isTestShop,
      onboarded: indiaDay(shop.trial?.convertedAt ?? shop.createdAt), plan: shop.billingPlan, due: shop.billingDueAt && indiaDay(shop.billingDueAt),
      billingState: billingState(shop.billingPlan, shop.billingDueAt, now), owner: shop.user?.username ?? '—',
      online: showActivity && shop.agents.some(agent => agentIsOnline(agent, +now)),
      lastSeen: showActivity ? shop.agents[0]?.lastSeenAt ?? null : null,
      preparedPaise: batches.reduce((sum, batch) => sum + (batch.status === 'PREPARED' ? batch.amountPaise : 0), 0),
      paidOutPaise: paidByShop.get(shop.id) ?? 0,
      payoutAccount: destination,
      accountUnavailable: !!shop.trial?.payoutDetails && !destination,
      payoutPhone: shop.payoutPhone ?? shop.trial?.phone ?? null,
      settlements: batches,
      stats: { ...emptyFinanceStats, ...statsByShop.get(shop.id) },
    };
  });
  return { shops: rows, subscriptionTotal: subscriptionTotal?._sum.amountPaise ?? 0 };
}
