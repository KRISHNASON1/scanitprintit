import { NextRequest, NextResponse } from 'next/server';
import { getShopManager } from '@/lib/admin-session';
import { parsePagePrice } from '@/lib/print-pricing';
import { prisma } from '@/lib/prisma';

const fail = (error: string, status = 400) => NextResponse.json({ error }, { status });

export async function POST(req: NextRequest, { params }: { params: Promise<{ shopId: string }> }) {
  try {
    const { shopId } = await params;
    if (!await getShopManager(shopId)) return fail('Unauthorized', 401);

    const body: Record<string, unknown> | null = await req.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return fail('Choose a valid setting to update.');
    const { autoPrintEnabled, simulationEnabled } = body;
    if ((autoPrintEnabled !== undefined && typeof autoPrintEnabled !== 'boolean') ||
        (simulationEnabled !== undefined && typeof simulationEnabled !== 'boolean')) {
      return fail('Switches must be on or off.');
    }
    const prices: { shopId: string; mode: 'BW' | 'COLOR'; minPages: number; pricePerPage: number }[] = [];
    if (body.pricing !== undefined) {
      const pricing = body.pricing as Record<string, unknown> | null;
      for (const mode of ['BW', 'COLOR'] as const) {
        const price = parsePagePrice(pricing?.[mode]);
        if (price === null || price <= 0) return fail('Enter a price greater than ₹0 with up to two decimal places.');
        prices.push({ shopId, mode, minPages: 1, pricePerPage: price });
      }
    }

    // Lock the shop so the switches and prices change together, and two edits cannot mix.
    const saved = await prisma.$transaction(async tx => {
      const [shop] = await tx.$queryRaw<{ isTestShop: boolean }[]>`SELECT "isTestShop" FROM "Shop" WHERE "id" = ${shopId} FOR UPDATE`;
      if (!shop) return false;
      await tx.shop.update({ where: { id: shopId }, data: {
        autoPrintEnabled, ...(shop.isTestShop ? { simulationEnabled } : {}),
      } });
      if (prices.length) {
        // Replace only the base prices; bulk rates (minPages > 1) are set from the agent.
        await tx.shopPricingTier.deleteMany({ where: { shopId, minPages: { lte: 1 } } });
        await tx.shopPricingTier.createMany({ data: prices });
      }
      return true;
    });
    return saved ? NextResponse.json({ success: true }) : fail('Shop not found', 404);
  } catch (error) {
    console.error('Settings update error:', error);
    return fail('Failed to update settings', 500);
  }
}
