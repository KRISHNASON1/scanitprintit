import { NextResponse } from 'next/server';
import { getAuthenticatedAgent } from '@/lib/agent-auth';
import { emptyFinanceStats, orderFinanceStats } from '@/lib/admin-finance';
import { prisma } from '@/lib/prisma';
import { indiaDay, payoutWindow } from '@/lib/shop-finance';

const pageSize = 20;

function reply(body: object, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

type Transfer = {
  amountPaise: number;
  transferredAt: Date;
  throughDate: Date;
  transferReference: string;
  orders: number;
  total: number;
  sentPaise: number;
};

export async function GET(request: Request) {
  try {
    const agent = await getAuthenticatedAgent(request);
    if (!agent?.shopId) return reply({ error: 'Unauthorized' }, 401);
    const { shopId } = agent;
    const params = new URL(request.url).searchParams;
    const pageText = params.get('page') ?? '1';
    const page = Number(pageText);
    if (!/^[1-9]\d{0,8}$/.test(pageText) || page * pageSize > 2147483647) {
      return reply({ error: 'Invalid payout page.' }, 400);
    }

    // A concurrent admin clearance must appear on exactly one side of this snapshot.
    const now = new Date();
    const window = payoutWindow(undefined, now);
    const data = await prisma.$transaction(async tx => {
      const [stats = emptyFinanceStats] = await orderFinanceStats(window, now, shopId, tx);
      const rows = await tx.$queryRaw<Transfer[]>`
        SELECT p."amountPaise", p."transferredAt", p."throughDate", p."transferReference",
          (SELECT count(*)::int FROM "ShopPayoutItem" i WHERE i."payoutId" = p.id) AS orders,
          count(*) OVER ()::int AS total, (sum(p."amountPaise") OVER ())::double precision AS "sentPaise"
        FROM "ShopPayout" p
        WHERE p."shopId" = ${shopId} AND p.status = 'PAID'
        ORDER BY p."closedAt" DESC NULLS LAST, p.id DESC
        LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}
      `;
      if (page > 1 && !rows.length) return null;
      return {
        day: window.day, page, pageSize, total: rows[0]?.total ?? 0,
        outstandingPaise: stats.outstandingPaise,
        earlierPaise: stats.outstandingPaise - stats.dayOutstandingPaise,
        todayPaise: stats.dayEarnedPaise,
        inReviewPaise: stats.reservedPaise,
        sentPaise: rows[0]?.sentPaise ?? 0,
        transfers: rows.map(row => ({
          amountPaise: row.amountPaise, orders: row.orders, reference: row.transferReference,
          transferDay: indiaDay(row.transferredAt), throughDay: indiaDay(row.throughDate),
        })),
      };
    }, { isolationLevel: 'RepeatableRead' });
    return data ? reply(data) : reply({ error: 'Payout page not found.' }, 404);
  } catch {
    return reply({ error: 'Could not load payouts. Please try again.' }, 500);
  }
}
