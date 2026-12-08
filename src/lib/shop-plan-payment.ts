import { randomBytes } from 'node:crypto';
import { Prisma, type ShopPlan, type ShopPlanPayment } from '@prisma/client';
import { cashfreeEnvironment, cashfreeOrderRecords, verifiedCapture, type CashfreePayment } from './cashfree-payment';
import { prisma } from './prisma';
import { indiaDay, indiaMidnight, renewalDate } from './shop-finance';

// Plans the owner buys in the Windows app. Cashfree order ids for them start with PLAN- so the
// webhook can tell them from customer print orders.
export const PLAN_ORDER_PREFIX = 'PLAN-';
export const isPlanOrderId = (value: unknown): value is string =>
  typeof value === 'string' && value.startsWith(PLAN_ORDER_PREFIX) && value.length <= 45;
export const newPlanOrderId = () => PLAN_ORDER_PREFIX + randomBytes(12).toString('hex');

type PlanPayment = Pick<ShopPlanPayment, 'id' | 'shopId' | 'plan' | 'amountPaise' | 'paidAt'>;

/** The verified Cashfree capture for this plan payment, or null when the amount or status does not match. */
export function planCapture(payment: Pick<ShopPlanPayment, 'amountPaise'>, record: CashfreePayment, eventTime?: string) {
  const asOrder = { totalAmount: payment.amountPaise / 100 } as Parameters<typeof verifiedCapture>[0];
  return verifiedCapture(asOrder, record, eventTime);
}

/**
 * Starts or extends the shop's plan for one payment, as a ShopBillingEntry. A first purchase ends the
 * free trial and starts the plan today. A renewal or plan change starts when the paid period ends,
 * or today if that date has passed. Lifetime has no next due date.
 */
export async function applyPlanPayment(tx: Prisma.TransactionClient, input: {
  shopId: string; plan: ShopPlan; amountPaise: number; reference: string; paidAt: Date; recordedBy: string;
}) {
  const shop = await tx.shop.findUniqueOrThrow({
    where: { id: input.shopId },
    select: { billingPlan: true, billingDueAt: true, billingAnchorDay: true, trial: { select: { convertedAt: true } } },
  });
  const today = indiaMidnight(indiaDay(input.paidAt))!;
  const onPlan = Boolean(shop.billingPlan) && (!shop.trial || Boolean(shop.trial.convertedAt));
  const continues = onPlan && shop.billingDueAt && shop.billingDueAt > today;
  const periodStart = continues ? shop.billingDueAt! : today;
  const anchorDay = continues && shop.billingAnchorDay ? shop.billingAnchorDay : Number(indiaDay(periodStart).slice(-2));
  const nextDueAt = renewalDate(periodStart, input.plan, anchorDay);
  await tx.shopBillingEntry.create({ data: {
    shopId: input.shopId, plan: input.plan, amountPaise: input.amountPaise, reference: input.reference,
    receivedAt: input.paidAt, periodStart, nextDueAt, recordedBy: input.recordedBy,
  } });
  await tx.shop.update({ where: { id: input.shopId }, data: {
    billingPlan: input.plan, billingDueAt: nextDueAt, billingAnchorDay: anchorDay,
    ...(onPlan ? {} : { billingStartDate: periodStart }),
  } });
  await tx.shopTrial.updateMany({ where: { shopId: input.shopId, convertedAt: null }, data: { convertedAt: input.paidAt } });
  return { plan: input.plan, nextDueAt };
}

/** Marks the payment paid and applies its plan once, however many times Cashfree or the app report it. */
export async function confirmPlanPayment(payment: PlanPayment, capture: { paidAt: Date; paymentReference: string }) {
  if (payment.paidAt) return true;
  const reference = `${cashfreeEnvironment}:${capture.paymentReference}`;
  try {
    await prisma.$transaction(async tx => {
      const claimed = await tx.shopPlanPayment.updateMany({
        where: { id: payment.id, paidAt: null },
        data: { paidAt: capture.paidAt, paymentReference: reference },
      });
      if (!claimed.count) return;
      await applyPlanPayment(tx, {
        shopId: payment.shopId, plan: payment.plan, amountPaise: payment.amountPaise,
        reference, paidAt: capture.paidAt, recordedBy: 'cashfree',
      });
    });
  } catch (error) {
    // The webhook and the app's status check can race: the other one recorded it.
    if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
  }
  return true;
}

/** Asks Cashfree whether a pending plan payment succeeded, and applies it if so. */
export async function settlePlanPayment(payment: PlanPayment) {
  if (payment.paidAt) return true;
  const records = await cashfreeOrderRecords<CashfreePayment>(payment.id, 'payments');
  const captures = records.flatMap(record => planCapture(payment, record) ?? []);
  if (captures.length !== 1) {
    if (captures.length > 1) console.warn('[Plan payment] Several captures need review', { id: payment.id });
    return false;
  }
  return confirmPlanPayment(payment, captures[0]);
}
