import { DAY_MS } from './shop-finance';

export const SHOP_TRIAL_DAYS = 3;
export const SHOP_TRIAL_MS = SHOP_TRIAL_DAYS * DAY_MS;
export const shopOrderClosedMessage = 'This shop is not accepting new orders right now.';

export const trialAccessSelect = { endsAt: true, convertedAt: true } as const;
export const shopOrderAccessSelect = { status: true, trial: { select: trialAccessSelect } } as const;

type TrialAccess = { endsAt: Date; convertedAt: Date | null };
type ShopAccess = { status: string; trial?: TrialAccess | null };

export function trialState(trial: TrialAccess | null | undefined, now = new Date()): 'active' | 'expired' | 'converted' | null {
  if (!trial) return null;
  if (trial.convertedAt) return 'converted';
  return trial.endsAt > now ? 'active' : 'expired';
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
