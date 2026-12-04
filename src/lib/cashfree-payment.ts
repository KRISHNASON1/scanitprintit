import type { Order, Prisma, Shop } from '@prisma/client';
import { prisma } from './prisma';
import { paise } from './shop-finance';

export const cashfreeEnvironment = process.env.CASHFREE_ENV === 'PRODUCTION' ? 'PRODUCTION' : 'SANDBOX';
const cashfreeBase = cashfreeEnvironment === 'PRODUCTION' ? 'https://api.cashfree.com' : 'https://sandbox.cashfree.com';

export type CashfreePayment = {
  cf_payment_id?: string | number;
  payment_amount?: number;
  payment_currency?: string;
  payment_status?: string;
  payment_time?: string;
  payment_completion_time?: string;
  is_captured?: boolean;
};

export type CashfreeRefund = {
  cf_refund_id?: string | number;
  cf_payment_id?: string | number;
  order_id?: string;
  refund_amount?: number;
  refund_currency?: string;
  refund_status?: string;
  processed_at?: string | null;
  created_at?: string;
};

type PaymentOrder = Pick<Order, 'id' | 'status' | 'totalAmount' | 'paidAt' | 'paymentReference' | 'cashfreeOrderId'> &
  { shop: Pick<Shop, 'isTestShop' | 'simulationEnabled' | 'autoPrintEnabled'> };

function providerDate(value: string | undefined | null) {
  if (typeof value !== 'string' || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) return null;
  const time = new Date(value);
  return Number.isFinite(+time) && +time <= Date.now() + 5 * 60_000 ? time : null;
}

export function verifiedCapture(order: PaymentOrder, payment: CashfreePayment, successTime?: string) {
  if (payment.payment_status !== 'SUCCESS' || payment.is_captured === false ||
      payment.payment_currency !== 'INR' || typeof payment.payment_amount !== 'number' ||
      paise(payment.payment_amount) !== paise(order.totalAmount) || order.totalAmount <= 0 ||
      !payment.cf_payment_id) return null;
  const paidAt = providerDate(payment.payment_completion_time) ?? providerDate(successTime) ?? providerDate(payment.payment_time);
  return paidAt ? { paidAt, paymentReference: String(payment.cf_payment_id) } : null;
}

export function confirmedRefund(refund: CashfreeRefund, successTime?: string) {
  const amount = typeof refund.refund_amount === 'number' ? paise(refund.refund_amount) : 0;
  const refundedAt = providerDate(refund.processed_at) ?? providerDate(successTime) ?? providerDate(refund.created_at);
  return refund.refund_status === 'SUCCESS' && refund.refund_currency === 'INR' && refund.cf_refund_id &&
    Number.isSafeInteger(amount) && amount > 0 && amount <= 2_147_483_647 && refundedAt
    ? {
      id: `${cashfreeEnvironment}:${refund.cf_refund_id}`,
      paymentReference: refund.cf_payment_id ? String(refund.cf_payment_id) : null,
      amountPaise: amount, refundedAt,
    }
    : null;
}

export async function cashfreeOrderRecords<T>(order: string, records: 'payments' | 'refunds'): Promise<T[]> {
  const appId = process.env.CASHFREE_APP_ID;
  const secret = process.env.CASHFREE_SECRET_KEY;
  if (!appId || !secret) throw new Error('Cashfree is not configured.');
  const response = await fetch(`${cashfreeBase}/pg/orders/${encodeURIComponent(order)}/${records}`, {
    headers: { 'x-api-version': '2023-08-01', 'x-client-id': appId, 'x-client-secret': secret },
    cache: 'no-store', signal: AbortSignal.timeout(4000),
  });
  if (!response.ok) throw new Error(`Cashfree returned ${response.status} for ${records}.`);
  const data: unknown = await response.json();
  if (!Array.isArray(data)) throw new Error('Cashfree sent an unexpected response.');
  return data;
}

export async function recordCashfreePayment(order: PaymentOrder, capture: NonNullable<ReturnType<typeof verifiedCapture>>,
  refunds: NonNullable<ReturnType<typeof confirmedRefund>>[] = []) {
  const fields = {
    ...capture,
    paymentEnvironment: cashfreeEnvironment,
    paymentIsTest: order.shop.isTestShop || order.shop.simulationEnabled,
  };
  await prisma.$transaction(async tx => {
    await lockPaymentOrder(tx, order.id);
    await saveRefunds(tx, order.id, refunds);
    const where = { id: order.id, paidAt: null, cashfreeOrderId: order.cashfreeOrderId };
    const refundStatus = await refundHoldStatus(tx, order.id, order.totalAmount, capture.paymentReference);
    const unavailableFile = { OR: [{ status: 'EXPIRED' }, { expiresAt: { lte: new Date() } }] };
    const updated = await tx.order.updateMany({
      where: { ...where, status: 'AWAITING_PAYMENT', files: { some: {}, none: unavailableFile } },
      data: { ...fields, status: refundStatus ?? (order.shop.autoPrintEnabled ? 'PAID_QUEUED' : 'AWAITING_APPROVAL') },
    });
    if (!updated.count) {
      await tx.order.updateMany({
        where: { ...where, status: 'AWAITING_PAYMENT' },
        data: { ...fields, status: refundStatus ?? 'NEEDS_ATTENTION' },
      });
      await tx.order.updateMany({ where, data: fields });
    }
    if (refundStatus) await holdRefundedOrder(tx, order.id, refundStatus);
  });
  return prisma.order.findUniqueOrThrow({ where: { id: order.id }, select: { status: true } });
}

type RefundRecord = NonNullable<ReturnType<typeof confirmedRefund>>;
type RefundHoldStatus = 'CANCELLED_REFUNDED' | 'NEEDS_ATTENTION';

function lockPaymentOrder(tx: Prisma.TransactionClient, orderId: string) {
  return tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${orderId} FOR UPDATE`;
}

async function saveRefunds(tx: Prisma.TransactionClient, orderId: string, refunds: RefundRecord[]) {
  if (refunds.length) await tx.orderRefund.createMany({
    data: refunds.map(refund => ({ ...refund, orderId })),
    skipDuplicates: true,
  });
}

async function refundHoldStatus(tx: Prisma.TransactionClient, orderId: string, totalAmount: number, paymentReference: string | null) {
  const matched = await tx.orderRefund.aggregate({
    where: { orderId, ...(paymentReference ? { OR: [{ paymentReference }, { paymentReference: null }] } : {}) },
    _sum: { amountPaise: true },
  });
  const amount = matched._sum.amountPaise ?? 0;
  return amount > 0 ? amount >= paise(totalAmount) ? 'CANCELLED_REFUNDED' : 'NEEDS_ATTENTION' : null;
}

function holdRefundedOrder(tx: Prisma.TransactionClient, orderId: string, status: RefundHoldStatus) {
  return tx.order.updateMany({
    where: { id: orderId, status: { in: status === 'CANCELLED_REFUNDED'
      ? ['AWAITING_APPROVAL', 'PAID_QUEUED', 'NEEDS_ATTENTION', 'CANCELLED']
      : ['AWAITING_APPROVAL', 'PAID_QUEUED'] } },
    data: { status },
  });
}

export async function recordCashfreeRefund(order: Pick<PaymentOrder, 'id' | 'totalAmount'>, refund: RefundRecord) {
  await prisma.$transaction(async tx => {
    await lockPaymentOrder(tx, order.id);
    await saveRefunds(tx, order.id, [refund]);
    const current = await tx.order.findUniqueOrThrow({ where: { id: order.id }, select: { paymentReference: true } });
    const status = await refundHoldStatus(tx, order.id, order.totalAmount, current.paymentReference);
    if (status) await holdRefundedOrder(tx, order.id, status);
  });
}

export async function findCashfreeCapture(order: PaymentOrder) {
  if (!order.cashfreeOrderId) return null;
  const payments = await cashfreeOrderRecords<CashfreePayment>(order.cashfreeOrderId, 'payments');
  const matching = payments.flatMap(payment => verifiedCapture(order, payment) ?? []);
  return matching.find(payment => payment.paymentReference === order.paymentReference) ??
    (matching.length === 1 ? matching[0] : null);
}
