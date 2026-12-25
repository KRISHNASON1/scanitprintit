import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import crypto from 'crypto';
import { DAY_MS, indiaDay, indiaMidnight } from '@/lib/shop-finance';
import { trialAccessSelect, trialPrintsUsed } from '@/lib/shop-trial';

// ─── Auth helper (same as agent jobs route) ───────────────────────────────────
async function getAgentAndShop(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  if (!authHeader?.startsWith('Bearer ')) return null;
  const token = authHeader.split(' ')[1];
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  return prisma.agent.findFirst({
    where: { tokenHash },
    include: { shop: { include: { pricingTiers: { orderBy: { minPages: 'asc' } }, trial: { select: trialAccessSelect }, user: { select: { id: true } } } } },
  });
}

export async function GET(req: NextRequest) {
  try {
    const agent = await getAgentAndShop(req);
    if (!agent) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const shopId = agent.shopId;
    const now = new Date();
    const start = indiaMidnight(indiaDay(now))!;
    const day = { gte: start, lt: new Date(+start + DAY_MS) };

    // The queue check records "last seen" too: write only when that has not happened for a minute.
    if (agent.status !== 'ONLINE' || +now - +agent.lastSeenAt > 60_000) {
      await prisma.agent.update({
        where: { id: agent.id },
        data: { lastSeenAt: now, status: 'ONLINE' },
      });
    }

    const { trial } = agent.shop;
    const [todayOrders, printedPages, queue, printsUsed] = await Promise.all([
      prisma.order.findMany({
        where: { shopId, createdAt: day, status: { notIn: ['DRAFT', 'AWAITING_PAYMENT', 'EXPIRED'] } },
        include: { files: { select: { originalName: true } } },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.order.aggregate({
        where: { shopId, status: 'PRINTED', OR: [{ printedAt: day }, { printedAt: null, createdAt: day }] },
        _sum: { pageCount: true },
      }),
      prisma.order.findMany({
        where: { shopId, status: { in: ['PAID_QUEUED', 'PRINTING', 'NEEDS_ATTENTION', 'AWAITING_APPROVAL'] } },
        include: { files: { select: { originalName: true, cloudinaryUrl: true } } },
        orderBy: { createdAt: 'asc' },
      }),
      trial ? trialPrintsUsed(shopId, prisma) : 0,
    ]);

    // Revenue excludes cancelled orders
    const validOrders = todayOrders.filter(o => !o.status.startsWith('CANCELLED'));
    const totalRevenue  = validOrders.reduce((sum, o) => sum + o.totalAmount, 0);
    const failedCount   = todayOrders.filter(o => o.status === 'NEEDS_ATTENTION').length;

    return NextResponse.json({
      shop: { id: agent.shop.id, name: agent.shop.name, slug: agent.shop.slug },
      today: {
        orders:      todayOrders,
        totalOrders: validOrders.length,
        totalPages: printedPages._sum.pageCount ?? 0,
        totalRevenue,
        failedCount,
      },
      queue,
      agent: { status: 'ONLINE', lastSeenAt: now },
      trial: trial ? { ...trial, serverTime: +now, printLimit: null, printsUsed } : null,
      // The paid plan once the trial has ended in a purchase (or for shops that never had a trial).
      plan: agent.shop.billingPlan && (!trial || trial.convertedAt)
        ? { plan: agent.shop.billingPlan, nextDueAt: agent.shop.billingDueAt }
        : null,
      // False for a trial shop: its owner creates a Shop ID and password after paying for a plan.
      hasOwnerLogin: Boolean(agent.shop.user),
      settings: {
        autoPrintEnabled:  agent.shop.autoPrintEnabled,
        simulationEnabled: agent.shop.simulationEnabled,
        pricingTiers:      agent.shop.pricingTiers,
      },
    });
  } catch (error) {
    console.error('[/api/owner/dashboard]', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
