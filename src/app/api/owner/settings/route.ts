/**
 * /api/owner/settings
 * 
 * Token-authenticated (Bearer) settings endpoint for the Electron Agent.
 * Allows the agent to read and update shop settings without a browser session.
 */
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import crypto from 'crypto';
import { basePrice, parseBulkTiers, parsePagePrice } from '@/lib/print-pricing';

async function getAgentAndShop(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  if (!authHeader?.startsWith('Bearer ')) return null;
  const token = authHeader.split(' ')[1];
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  return prisma.agent.findFirst({
    where: { tokenHash },
    // Normal prices first: older agents read the first tier of each mode as the normal price.
    include: { shop: { include: { pricingTiers: { orderBy: { minPages: 'asc' } } } } },
  });
}

// GET — fetch current settings
export async function GET(req: NextRequest) {
  try {
    const agent = await getAgentAndShop(req);
    if (!agent) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const shop = agent.shop;
    return NextResponse.json({
      success: true,
      autoPrintEnabled:  shop.autoPrintEnabled,
      ...(shop.isTestShop ? { simulationEnabled: shop.simulationEnabled } : {}),
      pricingTiers:      shop.pricingTiers,
    });
  } catch (error) {
    console.error('[/api/owner/settings GET]', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

// PATCH — update settings
export async function PATCH(req: NextRequest) {
  try {
    const agent = await getAgentAndShop(req);
    if (!agent) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const body = await req.json().catch(() => null);
    const bad = (error: string) => NextResponse.json({ error }, { status: 400 });
    const keys = ['autoPrintEnabled', 'simulationEnabled', 'bwPricePerPage', 'colorPricePerPage', 'bulkTiers'];
    if (!body || typeof body !== 'object' || Array.isArray(body) || !Object.keys(body).length ||
        Object.keys(body).some(key => !keys.includes(key))) return bad('Choose a valid setting to update.');
    const shopId = agent.shopId;
    const updateData: { autoPrintEnabled?: boolean; simulationEnabled?: boolean } = {};
    for (const key of ['autoPrintEnabled', 'simulationEnabled'] as const) {
      if (!(key in body)) continue;
      if (typeof body[key] !== 'boolean') return bad('Switches must be on or off.');
      if (key === 'simulationEnabled' && !agent.shop.isTestShop) {
        // Older agents echo the current simulation setting with every pricing save.
        if (body[key] !== agent.shop.simulationEnabled) return bad('Simulation is available only for test shops.');
      } else updateData[key] = body[key];
    }
    const base = { BW: basePrice(agent.shop.pricingTiers, 'BW'), COLOR: basePrice(agent.shop.pricingTiers, 'COLOR') };
    const changedModes: ('BW' | 'COLOR')[] = [];
    for (const [mode, key] of [['BW', 'bwPricePerPage'], ['COLOR', 'colorPricePerPage']] as const) {
      if (!(key in body)) continue;
      const price = parsePagePrice(body[key]);
      if (price === null || price <= 0) return bad('Enter a price greater than ₹0 with up to two decimal places.');
      base[mode] = price;
      changedModes.push(mode);
    }

    const result = await prisma.$transaction(async tx => {
      // Serialize pricing edits for this shop. Bulk-only updates must compare against
      // the current base prices, including changes made on another PC.
      await tx.$queryRaw`SELECT "id" FROM "Shop" WHERE "id" = ${shopId} FOR UPDATE`;
      let bulk: { mode: 'BW' | 'COLOR'; minPages: number; pricePerPage: number }[] | null = null;
      if (body.bulkTiers !== undefined) {
        if (changedModes.length < 2) {
          const current = await tx.shopPricingTier.findMany({ where: { shopId } });
          for (const mode of ['BW', 'COLOR'] as const) {
            if (!changedModes.includes(mode)) base[mode] = basePrice(current, mode);
          }
        }
        const parsed = parseBulkTiers(body.bulkTiers, base);
        if ('error' in parsed) return parsed;
        bulk = parsed.tiers;
      }
      if (Object.keys(updateData).length) await tx.shop.update({ where: { id: shopId }, data: updateData });
      for (const mode of changedModes) {
        await tx.shopPricingTier.deleteMany({ where: { shopId, mode, minPages: { lte: 1 } } });
        await tx.shopPricingTier.createMany({ data: [{ shopId, mode, minPages: 1, pricePerPage: base[mode] }] });
      }
      if (bulk) {
        await tx.shopPricingTier.deleteMany({ where: { shopId, minPages: { gt: 1 } } });
        if (bulk.length) await tx.shopPricingTier.createMany({ data: bulk.map(tier => ({ shopId, ...tier })) });
      } else {
        for (const mode of changedModes) {
          await tx.shopPricingTier.deleteMany({ where: { shopId, mode, minPages: { gt: 1 }, pricePerPage: { gte: base[mode] } } });
        }
      }
      return { success: true, ...(bulk ? { bulkTiersSaved: new Set(bulk.map(tier => tier.minPages)).size } : {}) };
    });
    return 'error' in result ? bad(result.error!) : NextResponse.json(result);
  } catch (error) {
    console.error('[/api/owner/settings PATCH]', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
