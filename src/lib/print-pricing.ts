// Per-page pricing for a shop. Pure: used by the server (order totals) and the customer page.
//
// A shop has one base tier per mode (minPages 1) and optional bulk tiers (minPages > 1).
// A bulk tier applies to the whole order once its page count is reached: with
// { minPages: 100, pricePerPage: 1.5 }, a 120-page order costs 120 × ₹1.50.

export type PrintMode = 'BW' | 'COLOR';
export type PriceTier = { mode: string; minPages: number; maxPages?: number | null; pricePerPage: number };
export type BulkRate = { minPages: number; pricePerPage: number };

export const MAX_BULK_TIERS = 3;
/** Limits for one order, so a typo or a prank cannot send a shop's printer millions of pages. */
export const MAX_COPIES = 999;
export const MAX_ORDER_FILES = 100;
export const MAX_ORDER_PAGES = 100_000;
const DEFAULT_PRICE = 5;

const forMode = (tiers: readonly PriceTier[], mode: PrintMode) => tiers.filter(tier => tier.mode === mode);
// Rows saved before bulk rates existed may come without a page count; they are base prices.
const from = (tier: PriceTier) => tier.minPages ?? 1;

/** The normal per-page price for a mode (the tier with the lowest page count). */
export function basePrice(tiers: readonly PriceTier[], mode: PrintMode): number {
  const pool = forMode(tiers, mode);
  const base = [...(pool.length ? pool : tiers)].sort((a, b) => from(a) - from(b))[0];
  return base?.pricePerPage || DEFAULT_PRICE;
}

/** Bulk rates for a mode, smallest page count first. Rates that are not cheaper than the base price are ignored. */
export function bulkRates(tiers: readonly PriceTier[], mode: PrintMode): BulkRate[] {
  const base = basePrice(tiers, mode);
  return forMode(tiers, mode)
    .filter(tier => from(tier) > 1 && tier.pricePerPage < base)
    .sort((a, b) => from(a) - from(b))
    .map(({ minPages, pricePerPage }) => ({ minPages, pricePerPage }));
}

/** The per-page price an order of `pages` pages pays, and the bulk rate it used, if any. */
export function priceFor(tiers: readonly PriceTier[], mode: PrintMode, pages: number) {
  const base = basePrice(tiers, mode);
  let bulk: BulkRate | null = null;
  for (const tier of forMode(tiers, mode)) {
    if (from(tier) <= 1 || from(tier) > pages) continue;
    if (tier.maxPages != null && pages > tier.maxPages) continue;
    if (tier.pricePerPage >= base) continue;
    if (!bulk || tier.minPages > bulk.minPages) bulk = { minPages: tier.minPages, pricePerPage: tier.pricePerPage };
  }
  return { pricePerPage: bulk ? bulk.pricePerPage : base, basePrice: base, bulk };
}

/** Order total in rupees, rounded to paise. */
export function totalFor(tiers: readonly PriceTier[], mode: PrintMode, pages: number) {
  return Math.round(pages * priceFor(tiers, mode, pages).pricePerPage * 100) / 100;
}

/** A price expressed in rupees, with up to two decimal places. */
export function parsePagePrice(input: unknown): number | null {
  if (typeof input !== 'number' && typeof input !== 'string') return null;
  const text = String(input).trim();
  if (!/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(text)) return null;
  const price = Number(text);
  return Number.isSafeInteger(Math.round(price * 100)) ? price : null;
}

/**
 * Checks bulk rates sent from the shop's settings: [{ minPages, bw, color }].
 * A blank price means no bulk rate for that mode. Returns tier rows or an error message.
 */
export function parseBulkTiers(input: unknown, base: Record<PrintMode, number>):
  { tiers: { mode: PrintMode; minPages: number; pricePerPage: number }[] } | { error: string } {
  if (!Array.isArray(input)) return { error: 'Bulk rates are not in the expected format.' };
  if (input.length > MAX_BULK_TIERS) return { error: `Add up to ${MAX_BULK_TIERS} bulk rates.` };
  const tiers: { mode: PrintMode; minPages: number; pricePerPage: number }[] = [];
  const seen = new Set<number>();
  for (const row of input) {
    const rawPages = row?.minPages;
    const minPages = typeof rawPages === 'number' || (typeof rawPages === 'string' && /^\d+$/.test(rawPages)) ? Number(rawPages) : NaN;
    if (!Number.isSafeInteger(minPages) || minPages < 2 || minPages > MAX_ORDER_PAGES) {
      return { error: 'Bulk rates start from 2 pages or more (whole numbers).' };
    }
    if (seen.has(minPages)) return { error: `There are two bulk rates from ${minPages} pages.` };
    seen.add(minPages);
    let priced = false;
    for (const [mode, key, label] of [['BW', 'bw', 'Black & white'], ['COLOR', 'color', 'Colour']] as const) {
      const raw = row?.[key];
      if (raw === null || raw === undefined || raw === '') continue;
      const price = parsePagePrice(raw);
      if (price === null || price <= 0) return { error: `${label} bulk rate must be positive with at most two decimal places.` };
      if (price >= base[mode]) return { error: `${label} bulk rate from ${minPages} pages must be less than the normal ₹${base[mode]}/page.` };
      tiers.push({ mode, minPages, pricePerPage: price });
      priced = true;
    }
    if (!priced) return { error: `Enter a price for the bulk rate from ${minPages} pages, or remove it.` };
  }
  return { tiers };
}
