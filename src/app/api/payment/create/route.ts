import { NextResponse } from 'next/server';
import { cashfreeEnvironment } from '@/lib/cashfree-payment';
import { prisma } from '@/lib/prisma';
import { shopAcceptsOrders, shopOrderAccessSelect, shopOrderClosedMessage, trialState } from '@/lib/shop-trial';

const cashfreeBase = cashfreeEnvironment === 'PRODUCTION' ? 'https://api.cashfree.com' : 'https://sandbox.cashfree.com';

export async function POST(request: Request) {
  try {
    const { orderId, customerName } = await request.json();
    if (typeof orderId !== 'string') return NextResponse.json({ error: 'orderId required' }, { status: 400 });
    const order = await prisma.order.findUnique({
      where: { id: orderId }, include: { shop: { select: { name: true, ...shopOrderAccessSelect } }, files: { select: { expiresAt: true, status: true } } },
    });
    if (!order) return NextResponse.json({ error: 'Order not found' }, { status: 404 });
    if (order.paymentReference) return NextResponse.json({ error: 'This order has already been paid.' }, { status: 409 });
    if (order.status !== 'AWAITING_PAYMENT') return NextResponse.json({ error: 'Order is not in a payable state' }, { status: 409 });
    const now = new Date();
    if (!shopAcceptsOrders(order.shop, now)) return NextResponse.json({ error: shopOrderClosedMessage }, { status: 409 });
    if (trialState(order.shop.trial, now) === 'active') {
      return NextResponse.json({ error: 'No payment is required during the free trial. Start a new order to print for free.' }, { status: 409 });
    }
    if (!order.files.length || order.files.some(file => file.expiresAt <= now || file.status === 'EXPIRED')) {
      return NextResponse.json({ error: 'The print files expired. Start a new order to continue.' }, { status: 422 });
    }
    const appId = process.env.CASHFREE_APP_ID;
    const secret = process.env.CASHFREE_SECRET_KEY;
    if (!appId || !secret) return NextResponse.json({ error: 'Payments are unavailable.' }, { status: 503 });

    // Store a stable reference before contacting Cashfree so retries and early webhooks match the same order.
    const cashfreeOrderId = order.cashfreeOrderId ?? `PD-${order.id}`;
    const stored = await prisma.order.updateMany({
      where: { id: order.id, status: 'AWAITING_PAYMENT', paymentReference: null,
        OR: [{ cashfreeOrderId: null }, { cashfreeOrderId }] },
      data: { cashfreeOrderId, ...(typeof customerName === 'string' && customerName.trim()
        ? { customerName: customerName.trim().slice(0, 100) } : {}) },
    });
    if (!stored.count) return NextResponse.json({ error: 'The order changed, refresh its status.' }, { status: 409 });

    const headers = { 'x-api-version': '2023-08-01', 'x-client-id': appId, 'x-client-secret': secret };
    const getOrder = () => fetch(`${cashfreeBase}/pg/orders/${encodeURIComponent(cashfreeOrderId)}`, {
      headers, cache: 'no-store', signal: AbortSignal.timeout(5000),
    });
    // Return to the site the customer is on (e.g. localhost while testing in sandbox).
    const appUrl = process.env.NEXT_PUBLIC_APP_URL || (cashfreeEnvironment === 'SANDBOX' ? new URL(request.url).origin : 'https://www.scanitprintit.in');
    let response = order.cashfreeOrderId ? await getOrder() : null;
    if (!response || response.status === 404) {
      const expiresAt = Math.min(...order.files.map(file => +file.expiresAt));
      if (expiresAt <= Date.now()) return NextResponse.json({ error: 'The order expired. Start a new order to continue.' }, { status: 409 });
      response = await fetch(`${cashfreeBase}/pg/orders`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json', 'x-idempotency-key': order.id },
        signal: AbortSignal.timeout(8000),
        body: JSON.stringify({
          order_id: cashfreeOrderId,
          order_amount: Number(order.totalAmount.toFixed(2)),
          order_currency: 'INR',
          order_expiry_time: new Date(expiresAt).toISOString(),
          order_note: `ScanItPrintIt order ${order.orderNumber} at ${order.shop.name}`,
          customer_details: { customer_id: order.id, customer_phone: '9999999999', customer_name: 'ScanItPrintIt Customer' },
          order_meta: {
            return_url: `${appUrl}/o/${order.id}?payment_status={payment_status}`,
            // Cashfree only calls https webhooks; on localhost the status poll confirms the payment instead.
            ...(appUrl.startsWith('https://') ? { notify_url: `${appUrl}/api/webhooks/cashfree` } : {}),
          },
        }),
      });
      if (response.status === 409) response = await getOrder();
    }
    if (!response.ok) {
      const detail = await response.json().catch(() => null);
      console.error('Cashfree order failed', response.status, detail?.code, detail?.message);
      return NextResponse.json({ error: 'Payment gateway error. Please try again.' }, { status: 502 });
    }
    const data = await response.json();
    if (data.order_status === 'PAID') return NextResponse.json({ error: 'This order has already been paid.' }, { status: 409 });
    if (data.order_status !== 'ACTIVE' || !data.payment_session_id) {
      return NextResponse.json({ error: 'This payment session is no longer available. Start a new order.' }, { status: 409 });
    }
    // The browser SDK must run in the same environment that created the session.
    return NextResponse.json({ payment_session_id: data.payment_session_id, mode: cashfreeEnvironment === 'PRODUCTION' ? 'production' : 'sandbox' });
  } catch (error) {
    console.error('Payment session failed', error instanceof Error ? error.name : undefined);
    return NextResponse.json({ error: 'Could not open payment. Try again.' }, { status: 502 });
  }
}
