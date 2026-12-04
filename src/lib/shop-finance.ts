import type { ShopPlan } from '@prisma/client';

export const DAY_MS = 86_400_000;
const IST_OFFSET = 330 * 60_000;

export const SHOP_PLANS = {
  MONTHLY: { label: 'Monthly', amountPaise: 30_000, months: 1 },
  ANNUAL: { label: 'Annual', amountPaise: 200_000, months: 12 },
  LIFETIME: { label: 'Lifetime', amountPaise: 500_000, months: 0 },
} satisfies Record<ShopPlan, { label: string; amountPaise: number; months: number }>;

export function isShopPlan(value: unknown): value is ShopPlan {
  return typeof value === 'string' && Object.hasOwn(SHOP_PLANS, value);
}

export function paise(rupees: number) {
  return Math.round(rupees * 100);
}

const moneyFormatter = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
export const money = (amountPaise: number) => moneyFormatter.format(amountPaise / 100);

export function indiaDay(time: Date | number = new Date()) {
  return new Date(Number(time) + IST_OFFSET).toISOString().slice(0, 10);
}

export function indiaMidnight(day: unknown) {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const date = new Date(day + 'T00:00:00+05:30');
  return Number.isFinite(+date) && indiaDay(date) === day ? date : null;
}

export function payoutWindow(requestedDay: unknown, now = new Date()) {
  const today = indiaMidnight(indiaDay(now))!;
  const yesterday = new Date(+today - DAY_MS);
  const requested = indiaMidnight(requestedDay);
  const start = requested && requested <= yesterday ? requested : yesterday;
  return { day: indiaDay(start), start, end: new Date(+start + DAY_MS), yesterday: indiaDay(yesterday) };
}

export function renewalDate(start: Date, plan: ShopPlan, anchorDay: number) {
  const { months } = SHOP_PLANS[plan];
  if (!months) return null;
  const local = new Date(+start + IST_OFFSET);
  const year = local.getUTCFullYear();
  const month = local.getUTCMonth() + months;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(anchorDay, lastDay)) - IST_OFFSET);
}

export function billingState(plan: ShopPlan | null, dueAt: Date | null, now = new Date()) {
  if (!plan) return 'Unassigned';
  if (!dueAt) return plan === 'LIFETIME' ? 'Lifetime paid' : 'Date missing';
  const days = Math.round((+dueAt - +indiaMidnight(indiaDay(now))!) / DAY_MS);
  if (days < 0) return 'Overdue';
  if (days === 0) return 'Due today';
  return days <= 7 ? 'Due soon' : 'Scheduled';
}

export function normalizeReference(value: unknown) {
  return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9 /_.-]{2,119}$/.test(value.trim())
    ? value.trim().replace(/\s+/g, ' ').toUpperCase()
    : null;
}
