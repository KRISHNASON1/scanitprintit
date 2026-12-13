import { ShopStatus, type Prisma } from '@prisma/client';
import { getPlatformAdmin } from '@/lib/admin-session';
import { adminShopSettings } from '@/lib/admin-shop-settings';
import { parsePagePrice } from '@/lib/print-pricing';
import { prisma } from '@/lib/prisma';

const switches = ['autoPrintEnabled', 'simulationEnabled', 'isTestShop'] as const;
const priceFields = { BW: 'bwPricePerPage', COLOR: 'colorPricePerPage' } as const;
const allowed = new Set<string>(['status', ...switches, ...Object.values(priceFields)]);
const fail = (error: string, status = 400) => Response.json({ error }, { status });

export async function PATCH(request: Request, { params }: { params: Promise<{ shopId: string }> }) {
  try {
    if (!await getPlatformAdmin()) return fail('Unauthorized', 401);
    if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') {
      return fail('Send the shop settings as JSON.', 415);
    }

    const body: Record<string, unknown> | null = await request.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body) || !Object.keys(body).length ||
        Object.keys(body).some(key => !allowed.has(key))) {
      return fail('Choose a valid setting to update.');
    }
    const update: Pick<Prisma.ShopUpdateInput, 'status' | typeof switches[number]> = {};
    if ('status' in body) {
      if (typeof body.status !== 'string' || !Object.hasOwn(ShopStatus, body.status)) return fail('Choose a listed shop status.');
      update.status = body.status as ShopStatus;
    }
    for (const key of switches) {
      if (!(key in body)) continue;
      const value = body[key];
      if (typeof value !== 'boolean') return fail('Switches must be on or off.');
      update[key] = value;
    }

    const { shopId } = await params;
    const prices: Prisma.ShopPricingTierCreateManyInput[] = [];
    for (const mode of ['BW', 'COLOR'] as const) {
      const key = priceFields[mode];
      if (!(key in body)) continue;
      const price = parsePagePrice(body[key]);
      if (price === null || price <= 0) return fail('Enter a price greater than ₹0 with up to two decimal places.');
      prices.push({ shopId, mode, minPages: 1, pricePerPage: price });
    }

    return await prisma.$transaction(async tx => {
      const [shop] = await tx.$queryRaw<{ id: string; isTestShop: boolean }[]>
        `SELECT "id", "isTestShop" FROM "Shop" WHERE "id" = ${shopId} FOR UPDATE`;
      if (!shop) return fail('Shop not found.', 404);
      if (update.simulationEnabled === true && !(update.isTestShop ?? shop.isTestShop)) {
        return fail('Enable Test Shop before turning on simulation.');
      }
      if (update.isTestShop === false) update.simulationEnabled = false;

      if (Object.keys(update).length) await tx.shop.update({ where: { id: shopId }, data: update });
      if (prices.length) {
        await tx.shopPricingTier.deleteMany({
          where: { shopId, minPages: { lte: 1 }, mode: { in: prices.map(price => price.mode) } },
        });
        await tx.shopPricingTier.createMany({ data: prices });
      }
      const current = await tx.shop.findUniqueOrThrow({
        where: { id: shopId }, include: { pricingTiers: true },
      });
      return Response.json({ success: true, settings: adminShopSettings(current) });
    });
  } catch (error) {
    console.error('Admin shop settings update failed', error instanceof Error ? error.name : 'Unknown error');
    return fail('Could not save shop settings. Try again.', 500);
  }
}
