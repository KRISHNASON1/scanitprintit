import { NextResponse } from 'next/server';
import { getAuthenticatedAgent } from '@/lib/agent-auth';
import { cashfreeEnvironment } from '@/lib/cashfree-payment';
import { prisma } from '@/lib/prisma';
import { isShopPlan, SHOP_PLANS } from '@/lib/shop-finance';
import { isPlanOrderId, newPlanOrderId, settlePlanPayment } from '@/lib/shop-plan-payment';

const cashfreeBase = cashfreeEnvironment === 'PRODUCTION' ? 'https://api.cashfree.com' : 'https://sandbox.cashfree.com';
// A checkout left open is reused for this long, so a second click does not start a second payment.
const REUSE_MS = 20 * 60_000;
const ORDER_LIFETIME_MS = 30 * 60_000;
const noStore = { 'Cache-Control': 'no-store' };
const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers: noStore });

function planState(shop: { billingPlan: string | null; billingDueAt: Date | null; trial: { convertedAt: Date | null } | null }) {
  const active = Boolean(shop.billingPlan) && (!shop.trial || Boolean(shop.trial.convertedAt));
  return { plan: active ? shop.billingPlan : null, nextDueAt: active ? shop.billingDueAt : null };
}

/** Starts (or reopens) a Cashfree checkout for a plan, for the shop this PC is signed in to. */
export async function POST(request: Request) {
  const agent = await getAuthenticatedAgent(request);
  if (!agent) return fail('Sign in again to continue.', 401);
  const body: { plan?: unknown } | null = await request.json().catch(() => null);
  const plan = body?.plan;
  if (!isShopPlan(plan)) return fail('Choose a plan.', 400);

  const shop = await prisma.shop.findUnique({
    where: { id: agent.shopId },
    select: { id: true, name: true, payoutPhone: true, billingPlan: true, billingDueAt: true, trial: { select: { phone: true, convertedAt: true } } },
  });
  if (!shop) return fail('Shop not found.', 404);
  const current = planState(shop);
  if (current.plan === 'LIFETIME' && !current.nextDueAt) return fail('Your shop already has the Lifetime plan.', 409);

  const appId = process.env.CASHFREE_APP_ID;
  const secret = process.env.CASHFREE_SECRET_KEY;
  if (!appId || !secret) return fail('Online plan payment is not available yet. Message us on WhatsApp to activate your plan.', 503);
  const headers = { 'x-api-version': '2023-08-01', 'x-client-id': appId, 'x-client-secret': secret };
  const amountPaise = SHOP_PLANS[plan].amountPaise;

  try {
    const recent = await prisma.shopPlanPayment.findFirst({
      where: { shopId: shop.id, plan, amountPaise, paidAt: null, createdAt: { gt: new Date(Date.now() - REUSE_MS) } },
      orderBy: { createdAt: 'desc' },
    });
    if (recent) {
      const response = await fetch(`${cashfreeBase}/pg/orders/${encodeURIComponent(recent.id)}`, {
        headers, cache: 'no-store', signal: AbortSignal.timeout(5000),
      });
      const data = response.ok ? await response.json() : null;
      if (data?.order_status === 'PAID' && await settlePlanPayment(recent)) {
        return NextResponse.json({ orderId: recent.id, paid: true }, { headers: noStore });
      }
      if (data?.order_status === 'ACTIVE' && data.payment_session_id) {
        return NextResponse.json({ orderId: recent.id, paymentSessionId: data.payment_session_id, environment: cashfreeEnvironment, plan, amountPaise }, { headers: noStore });
      }
    }

    const orderId = newPlanOrderId();
    await prisma.shopPlanPayment.create({ data: { id: orderId, shopId: shop.id, plan, amountPaise } });
    const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://www.scanitprintit.in';
    const phone = (shop.trial?.phone ?? shop.payoutPhone ?? '').replace(/\D/g, '').slice(-10);
    const response = await fetch(`${cashfreeBase}/pg/orders`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json', 'x-idempotency-key': orderId },
      signal: AbortSignal.timeout(8000),
      body: JSON.stringify({
        order_id: orderId,
        order_amount: amountPaise / 100,
        order_currency: 'INR',
        order_expiry_time: new Date(Date.now() + ORDER_LIFETIME_MS).toISOString(),
        order_note: `ScanItPrintIt ${SHOP_PLANS[plan].label} plan for ${shop.name}`.slice(0, 200),
        customer_details: { customer_id: shop.id, customer_phone: /^[6-9]\d{9}$/.test(phone) ? phone : '9999999999', customer_name: shop.name.slice(0, 100) },
        order_meta: { return_url: `${appUrl}/pay/plan/done?order={order_id}`, notify_url: `${appUrl}/api/webhooks/cashfree` },
      }),
    });
    const data = response.ok ? await response.json() : null;
    if (!data?.payment_session_id) {
      console.error('[Plan checkout] Cashfree did not open the order', { status: response.status });
      return fail('Could not open the payment page. Please try again.', 502);
    }
    return NextResponse.json({ orderId, paymentSessionId: data.payment_session_id, environment: cashfreeEnvironment, plan, amountPaise }, { headers: noStore });
  } catch (error) {
    console.error('[Plan checkout] failed', error instanceof Error ? error.name : undefined);
    return fail('Could not open the payment page. Please try again.', 502);
  }
}

/** The plan payment's state; asks Cashfree while it is still pending. */
export async function GET(request: Request) {
  const agent = await getAuthenticatedAgent(request);
  if (!agent) return fail('Sign in again to continue.', 401);
  const orderId = new URL(request.url).searchParams.get('order');
  if (!isPlanOrderId(orderId)) return fail('Payment not found.', 404);
  const payment = await prisma.shopPlanPayment.findFirst({ where: { id: orderId, shopId: agent.shopId } });
  if (!payment) return fail('Payment not found.', 404);

  let paid = Boolean(payment.paidAt);
  if (!paid) {
    try {
      paid = await settlePlanPayment(payment);
    } catch (error) {
      console.warn('[Plan payment] Cashfree check failed', error instanceof Error ? error.message : undefined);
    }
  }
  if (!paid) return NextResponse.json({ status: 'PENDING' }, { headers: noStore });
  const shop = await prisma.shop.findUniqueOrThrow({
    where: { id: agent.shopId }, select: { billingPlan: true, billingDueAt: true, trial: { select: { convertedAt: true } }, user: { select: { id: true } } },
  });
  // hasOwnerLogin is false for a trial shop that has just paid: the app then asks for a password.
  return NextResponse.json({ status: 'PAID', ...planState(shop), hasOwnerLogin: Boolean(shop.user) }, { headers: noStore });
}
