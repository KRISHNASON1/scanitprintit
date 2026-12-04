import { NextResponse } from 'next/server';
import { getPlatformAdmin } from '@/lib/admin-session';
import { prisma } from '@/lib/prisma';
import { indiaDay } from '@/lib/shop-finance';

function csv(rows: (string | number | null)[][], filename: string) {
  const data = rows.map(row => row.map(value => {
    const original = String(value ?? '');
    const safe = /^\s*[=+@-]|^[\t\r\n]/.test(original) ? "'" + original : original;
    return '"' + safe.replaceAll('"', '""') + '"';
  }).join(',')).join('\r\n');
  return new Response('\uFEFF' + data, { headers: {
    'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${filename}.csv"`,
    'Cache-Control': 'private, no-store',
  } });
}

export async function GET(request: Request, { params }: { params: Promise<{ shopId: string }> }) {
  if (!await getPlatformAdmin()) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { shopId } = await params;
  const query = new URL(request.url).searchParams;
  const shop = await prisma.shop.findUnique({ where: { id: shopId }, select: { name: true, slug: true } });
  if (!shop) return NextResponse.json({ error: 'Shop not found' }, { status: 404 });
  const filename = shop.slug.replace(/[^a-z0-9-]/ig, '-');

  if (query.get('type') === 'subscriptions') {
    const entries = await prisma.shopBillingEntry.findMany({ where: { shopId }, orderBy: { createdAt: 'desc' } });
    return csv([
      ['Shop', 'Entry', 'Plan', 'Amount (INR)', 'Reference', 'Received date (IST)', 'Period starts (IST)', 'Next due (IST)', 'Recorded (UTC)', 'Admin ID'],
      ...entries.map(entry => [shop.name, entry.reference ? 'Payment' : 'Plan set', entry.plan,
        entry.amountPaise == null ? '' : (entry.amountPaise / 100).toFixed(2), entry.reference,
        entry.receivedAt && indiaDay(entry.receivedAt), entry.periodStart && indiaDay(entry.periodStart),
        entry.nextDueAt && indiaDay(entry.nextDueAt), entry.createdAt.toISOString(), entry.recordedBy]),
    ], `${filename}-subscriptions`);
  }

  const payoutId = query.get('payout');
  const payouts = await prisma.shopPayout.findMany({
    where: { shopId, ...(payoutId ? { id: payoutId } : {}) }, orderBy: { createdAt: 'desc' },
    include: { items: { include: { order: { select: { orderNumber: true, paidAt: true, printedAt: true, pageCount: true, paymentReference: true } } } } },
  });
  if (payoutId && !payouts.length) return NextResponse.json({ error: 'Payout not found' }, { status: 404 });
  return csv([
    ['Shop', 'Batch', 'Batch status', 'Through date (IST)', 'Transfer date (IST)', 'Transfer reference', 'Order', 'Payment reference', 'Paid at (UTC)', 'Printed at (UTC)', 'Pages', 'Shop amount (INR)'],
    ...payouts.flatMap(payout => payout.items.map(({ order, amountPaise }) => [shop.name, payout.id, payout.status,
      indiaDay(payout.throughDate), payout.transferredAt && indiaDay(payout.transferredAt), payout.transferReference,
      order.orderNumber, order.paymentReference, order.paidAt?.toISOString() ?? null, order.printedAt?.toISOString() ?? null,
      order.pageCount, (amountPaise / 100).toFixed(2)])),
  ], `${filename}-payouts`);
}
