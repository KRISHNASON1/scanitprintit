import type { OrderStatus, Prisma } from '@prisma/client';
import { DAY_MS } from './shop-finance';

export const SHOP_TRIAL_HOURS = 24;
export const SHOP_TRIAL_MS = DAY_MS;
export const shopOrderClosedMessage = 'This shop is not accepting new orders right now.';

export const trialAccessSelect = { startedAt: true, endsAt: true, convertedAt: true } as const;
export const shopOrderAccessSelect = { status: true, trial: { select: trialAccessSelect } } as const;

type TrialAccess = { endsAt: Date; convertedAt: Date | null };
type ShopAccess = { status: string; trial?: TrialAccess | null };

export function trialState(trial: TrialAccess | null | undefined, now = new Date()): 'active' | 'expired' | 'converted' | null {
  if (!trial) return null;
  if (trial.convertedAt) return 'converted';
  return trial.endsAt > now ? 'active' : 'expired';
}

// Count pages from orders submitted to the print queue.
const uncountedTrialStatuses: OrderStatus[] = ['DRAFT', 'AWAITING_PAYMENT', 'CANCELLED', 'CANCELLED_REFUNDED', 'EXPIRED'];

/** Pages (copies included) the shop has sent to its printer queue. */
export async function trialPrintsUsed(shopId: string, tx: Prisma.TransactionClient) {
  const { _sum } = await tx.order.aggregate({
    where: { shopId, status: { notIn: uncountedTrialStatuses } },
    _sum: { pageCount: true },
  });
  return _sum.pageCount ?? 0;
}

export function shopAcceptsOrders(shop: ShopAccess | null, now = new Date()) {
  return shop?.status === 'ACTIVE' && trialState(shop.trial, now) !== 'expired';
}

export function normalizeTrialPhone(value: unknown) {
  if (typeof value !== 'string' || value.length > 28 || !/^\+?[0-9 ()-]+$/.test(value.trim())) return null;
  const digits = value.replace(/\D/g, '');
  const match = /^(?:91|0)?([6-9]\d{9})$/.exec(digits);
  return match ? '+91' + match[1] : null;
}

export const defaultShopPricing = [
  { mode: 'BW', minPages: 1, pricePerPage: 5 },
  { mode: 'COLOR', minPages: 1, pricePerPage: 10 },
] as const;
