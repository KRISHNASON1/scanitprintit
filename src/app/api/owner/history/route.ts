import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import crypto from 'crypto';
import { OrderStatus, type Prisma } from '@prisma/client';

async function getAgent(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  if (!authHeader?.startsWith('Bearer ')) return null;
  const token = authHeader.split(' ')[1];
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  return prisma.agent.findFirst({ where: { tokenHash } });
}

export async function GET(req: NextRequest) {
  try {
    const agent = await getAgent(req);
    if (!agent) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const { searchParams } = new URL(req.url);
    const from   = searchParams.get('from');
    const to     = searchParams.get('to');
    const status = searchParams.get('status');
    const mode   = searchParams.get('mode');
    const pageText = searchParams.get('page') ?? '1';
    const page = Number(pageText);
    const limit = 100;
    const validDate = (value: string) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
      const date = new Date(value);
      return Number.isFinite(+date) && date.toISOString().slice(0, 10) === value;
    };
    if ((from && !validDate(from)) || (to && !validDate(to)) || (from && to && from > to)) {
      return NextResponse.json({ error: 'Choose a valid date range, with the start date first.' }, { status: 400 });
    }
    if ((status && !Object.hasOwn(OrderStatus, status)) || (mode && !['BW', 'COLOR'].includes(mode)) ||
        !/^\d+$/.test(pageText) || !Number.isSafeInteger(page) || page < 1 || (page - 1) * limit > 2147483647) {
      return NextResponse.json({ error: 'Choose valid history filters and a positive page number.' }, { status: 400 });
    }

    const where: Prisma.OrderWhereInput = {
      shopId: agent.shopId,
      status: { notIn: ['DRAFT', 'AWAITING_PAYMENT', 'EXPIRED'] },
    };

    if (from || to) where.createdAt = { ...(from && { gte: new Date(from) }), ...(to && { lte: new Date(to + 'T23:59:59.999') }) };
    if (status) where.status = status as OrderStatus;
    if (mode) where.settings = { path: ['mode'], equals: mode };

    const [orders, total] = await Promise.all([
      prisma.order.findMany({
        where,
        include: { files: { select: { originalName: true } } },
        orderBy: { createdAt: 'desc' },
        take: limit,
        skip: (page - 1) * limit,
      }),
      prisma.order.count({ where }),
    ]);

    return NextResponse.json({ orders, total, page, limit });
  } catch (error) {
    console.error('[/api/owner/history]', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
