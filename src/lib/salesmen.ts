import type { Prisma } from '@prisma/client';
import { indiaDay, indiaMidnight } from '@/lib/shop-finance';

export const DEFAULT_COMMISSION_PAISE = 5_000;

export function salesShopSelect(now: Date) {
  const today = indiaMidnight(indiaDay(now))!;
  return {
    id: true, name: true, slug: true, user: { select: { username: true } }, status: true, isTestShop: true,
    trial: { select: { convertedAt: true } },
    billingEntries: {
      where: {
        amountPaise: { gt: 0 },
        receivedAt: { lte: now },
        AND: [
          { OR: [{ periodStart: null }, { periodStart: { lte: today } }] },
          { OR: [{ nextDueAt: { gt: today } }, { plan: 'LIFETIME', nextDueAt: null }] },
        ],
      },
      select: { plan: true },
      orderBy: [{ periodStart: { sort: 'desc', nulls: 'last' } }, { receivedAt: 'desc' }],
      take: 1,
    },
    salesCommission: { select: { salespersonId: true, amountPaise: true, recordedAt: true, reference: true } },
  } satisfies Prisma.ShopSelect;
}

export function activeSalesPlan(shop: Prisma.ShopGetPayload<{ select: ReturnType<typeof salesShopSelect> }>) {
  if (shop.isTestShop || shop.status !== 'ACTIVE' || (shop.trial && !shop.trial.convertedAt)) return null;
  return shop.billingEntries[0]?.plan ?? null;
}

export function salesUsername(value: unknown) {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{2,39}$/i.test(value.trim()) ? value.trim().toLowerCase() : null;
}

export function salesTotals(
  connected: { activePlan: string | null; salesCommission: object | null }[],
  person: { commissionPaise: number; commissions: { amountPaise: number }[] },
) {
  const active = connected.filter(shop => shop.activePlan);
  return {
    active,
    pendingPaise: active.filter(shop => !shop.salesCommission).length * person.commissionPaise,
    paidPaise: person.commissions.reduce((sum, payment) => sum + payment.amountPaise, 0),
  };
}
