import type { OrderStatus, Prisma } from '@prisma/client';
import { DAY_MS } from './shop-finance';

export const SHOP_TRIAL_HOURS = 24;
export const SHOP_TRIAL_MS = DAY_MS;
export const SHOP_TRIAL_PRINT_LIMIT = 10;
// 24-hour trials started from this moment get the 10-page limit. It must not be later than the deploy:
// 72-hour trials opened by the previous release are exempt by their length, whatever their start time.
export const TRIAL_PRINT_CAP_FROM = new Date('2026-12-04T00:00:00+05:30');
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

/** The trial's page limit, or null for trials started under the earlier unlimited 3-day offer. */
export function trialPrintLimit(trial: { startedAt: Date; endsAt: Date }) {
  return trial.startedAt >= TRIAL_PRINT_CAP_FROM && +trial.endsAt - +trial.startedAt <= SHOP_TRIAL_MS
    ? SHOP_TRIAL_PRINT_LIMIT : null;
}

// Orders that never reached the printer queue do not use up trial pages.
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
