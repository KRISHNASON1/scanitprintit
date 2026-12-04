import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { findCashfreeCapture, recordCashfreePayment } from '@/lib/cashfree-payment';

export async function GET(_request: Request, { params }: { params: Promise<{ orderId: string }> }) {
  const { orderId } = await params;
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: { shop: { select: { autoPrintEnabled: true, isTestShop: true, simulationEnabled: true } } },
  });
  if (!order) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  if (order.status === 'AWAITING_PAYMENT' && order.cashfreeOrderId && process.env.CASHFREE_APP_ID && process.env.CASHFREE_SECRET_KEY) {
    try {
      const capture = await findCashfreeCapture(order);
      if (capture) return NextResponse.json(await recordCashfreePayment(order, capture));
    } catch (error) {
      console.warn('[status poll] Cashfree payment verification failed', error instanceof Error ? error.message : undefined);
    }
  }
  return NextResponse.json({ status: order.status });
}
