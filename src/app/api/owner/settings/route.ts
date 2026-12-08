/**
 * /api/owner/settings
 * 
 * Token-authenticated (Bearer) settings endpoint for the Electron Agent.
 * Allows the agent to read and update shop settings without a browser session.
 */
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import crypto from 'crypto';
import { basePrice, parseBulkTiers } from '@/lib/print-pricing';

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
      simulationEnabled: shop.simulationEnabled,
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

    const body = await req.json();
    const shopId = agent.shopId;

    const updateData: any = {};
    if (body.autoPrintEnabled !== undefined) updateData.autoPrintEnabled = body.autoPrintEnabled;

    // Only test shops can toggle simulation
    if (agent.shop.isTestShop && body.simulationEnabled !== undefined) {
      updateData.simulationEnabled = body.simulationEnabled;
    }

    // Base prices — accepts { bwPricePerPage, colorPricePerPage }
    const hasBase = body.bwPricePerPage !== undefined || body.colorPricePerPage !== undefined;
    const base = {
      BW:    hasBase ? parseFloat(body.bwPricePerPage)    || 0 : basePrice(agent.shop.pricingTiers, 'BW'),
      COLOR: hasBase ? parseFloat(body.colorPricePerPage) || 0 : basePrice(agent.shop.pricingTiers, 'COLOR'),
    };

    // Bulk rates — accepts { bulkTiers: [{ minPages, bw, color }] }. Older agents never send this,
    // so their saves leave the shop's bulk rates as they are.
    let bulk: { mode: 'BW' | 'COLOR'; minPages: number; pricePerPage: number }[] | null = null;
    if (body.bulkTiers !== undefined) {
      const parsed = parseBulkTiers(body.bulkTiers, base);
      if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 });
      bulk = parsed.tiers;
    }

    await prisma.$transaction(async tx => {
      await tx.shop.update({ where: { id: shopId }, data: updateData });
      if (hasBase) {
        await tx.shopPricingTier.deleteMany({ where: { shopId, minPages: { lte: 1 } } });
        await tx.shopPricingTier.createMany({
          data: [
            { shopId, mode: 'BW',    minPages: 1, pricePerPage: base.BW },
            { shopId, mode: 'COLOR', minPages: 1, pricePerPage: base.COLOR },
          ],
        });
      }
      if (bulk) {
        await tx.shopPricingTier.deleteMany({ where: { shopId, minPages: { gt: 1 } } });
        if (bulk.length) await tx.shopPricingTier.createMany({ data: bulk.map(tier => ({ shopId, ...tier })) });
      } else if (hasBase) {
        // A bulk rate must stay cheaper than the normal price; drop any the new base price overtakes.
        await tx.shopPricingTier.deleteMany({ where: { shopId, minPages: { gt: 1 }, OR: [
          { mode: 'BW', pricePerPage: { gte: base.BW } },
          { mode: 'COLOR', pricePerPage: { gte: base.COLOR } },
        ] } });
      }
    });

    // bulkTiersSaved tells the agent this server stored its bulk rates (older servers ignore them).
    return NextResponse.json({ success: true, ...(bulk ? { bulkTiersSaved: new Set(bulk.map(tier => tier.minPages)).size } : {}) });
  } catch (error) {
    console.error('[/api/owner/settings PATCH]', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
