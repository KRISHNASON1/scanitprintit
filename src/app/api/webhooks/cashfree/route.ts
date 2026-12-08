import { createHmac, timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { confirmedRefund, recordCashfreePayment, recordCashfreeRefund, verifiedCapture, type CashfreePayment, type CashfreeRefund } from '@/lib/cashfree-payment';
import { paise } from '@/lib/shop-finance';
import { confirmPlanPayment, isPlanOrderId, planCapture } from '@/lib/shop-plan-payment';

type CashfreeEvent = {
  event_time?: string;
  data?: {
    order?: { order_id?: string; order_amount?: number; order_currency?: string };
    payment?: CashfreePayment;
    refund?: CashfreeRefund;
  };
};

export async function POST(request: Request) {
  const raw = await request.text();
  const timestamp = request.headers.get('x-webhook-timestamp');
  const signature = request.headers.get('x-webhook-signature');
  const secret = process.env.CASHFREE_SECRET_KEY;
  if (!secret || !timestamp || !signature) return NextResponse.json({ error: 'Invalid signature' }, { status: 401 });
  const expected = createHmac('sha256', secret).update(timestamp + raw).digest('base64');
  const provided = Buffer.from(signature);
  if (provided.length !== expected.length || !timingSafeEqual(Buffer.from(expected), provided)) {
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 });
  }

  let payload: CashfreeEvent;
  try {
    payload = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: 'Bad JSON' }, { status: 400 });
  }

  const event = payload?.data;
  const cashfreeOrderId = event?.order?.order_id ?? event?.refund?.order_id;
  if (typeof cashfreeOrderId !== 'string') return NextResponse.json({ ok: true });

  if (isPlanOrderId(cashfreeOrderId)) {
    // A plan bought in the Windows app, not a customer print order.
    const planPayment = await prisma.shopPlanPayment.findUnique({ where: { id: cashfreeOrderId } });
    if (!planPayment || planPayment.paidAt || event?.payment?.payment_status !== 'SUCCESS') return NextResponse.json({ ok: true });
    const capture = planCapture(planPayment, event.payment, payload.event_time);
    if (!capture || event.order?.order_currency !== 'INR' || typeof event.order.order_amount !== 'number' ||
        paise(event.order.order_amount) !== planPayment.amountPaise) {
      console.warn('[Cashfree webhook] Plan payment details require review', { id: planPayment.id });
      return NextResponse.json({ error: 'Payment details do not match' }, { status: 422 });
    }
    await confirmPlanPayment(planPayment, capture);
    return NextResponse.json({ ok: true });
  }

  const order = await prisma.order.findFirst({
    where: { cashfreeOrderId },
    include: { shop: { select: { autoPrintEnabled: true, isTestShop: true, simulationEnabled: true } } },
  });
  if (!order) return NextResponse.json({ ok: true });

  if (event?.refund) {
    const refund = confirmedRefund(event.refund, payload.event_time);
    if (refund) await recordCashfreeRefund(order, refund);
  } else if (event?.payment?.payment_status === 'SUCCESS' && !order.paidAt) {
    const capture = verifiedCapture(order, event.payment, payload.event_time);
    if (!capture || event.order?.order_currency !== 'INR' || typeof event.order.order_amount !== 'number' ||
        paise(event.order.order_amount) !== paise(order.totalAmount)) {
      console.warn('[Cashfree webhook] Payment details require review', { orderId: order.id });
      return NextResponse.json({ error: 'Payment details do not match' }, { status: 422 });
    }
    await recordCashfreePayment(order, capture);
  }

  return NextResponse.json({ ok: true });
}
