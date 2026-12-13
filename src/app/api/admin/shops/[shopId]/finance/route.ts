import { Prisma } from '@prisma/client';
import { NextResponse } from 'next/server';
import { getPlatformAdmin } from '@/lib/admin-session';
import { payoutOrders, payoutStillValid, PAYOUT_BATCH_SIZE } from '@/lib/admin-finance';
import { cashfreeOrderRecords, confirmedRefund, findCashfreeCapture, recordCashfreePayment, type CashfreeRefund } from '@/lib/cashfree-payment';
import { prisma } from '@/lib/prisma';
import { hashPassword } from '@/lib/passwords';
import { createShopOwner, generateShopPassword } from '@/lib/shop-owner';
import { normalizeTrialPhone } from '@/lib/shop-trial';
import { payoutWhatsAppHref } from '@/lib/payout-receipt';
import { indiaDay, indiaMidnight, isShopPlan, normalizeReference, payoutWindow, renewalDate, SHOP_PLANS } from '@/lib/shop-finance';

class FinanceError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

const financeActions = new Set([
  'setPayoutPhone', 'convertTrial', 'reconcile', 'preparePayout',
  'recordPayout', 'recordPayoutAndNotify', 'voidPayout', 'setPlan', 'recordSubscription',
]);

export async function POST(request: Request, { params }: { params: Promise<{ shopId: string }> }) {
  try {
    const admin = await getPlatformAdmin();
    if (!admin) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') {
      throw new FinanceError('Send the finance request as JSON.', 415);
    }
    const { shopId } = await params;
    const body: Record<string, unknown> | null = await request.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body) ||
        typeof body.action !== 'string' || !financeActions.has(body.action)) {
      throw new FinanceError('Choose a valid finance action.');
    }
    const andNotify = body.action === 'recordPayoutAndNotify';
    if (body.action === 'setPayoutPhone') {
      const phone = normalizeTrialPhone(body.phone);
      if (!phone) throw new FinanceError('Enter a valid Indian mobile number.');
      const updated = await prisma.shop.updateMany({ where: { id: shopId }, data: { payoutPhone: phone } });
      if (!updated.count) throw new FinanceError('Shop not found.', 404);
      return NextResponse.json({ message: 'Payout WhatsApp number saved.' });
    }
    const today = indiaMidnight(indiaDay())!;
    const convertingTrial = body.action === 'convertTrial';
    let login: { password: string; hash: string } | undefined;
    if (convertingTrial) {
      const date = indiaMidnight(body.date);
      if (!isShopPlan(body.plan) || !date || date > today || !normalizeReference(body.reference)) {
        throw new FinanceError('Choose a plan and enter the date received and payment reference.');
      }
      // A trial owner who set a Shop ID and password in the Windows app keeps them: no new login is issued.
      const owner = await prisma.user.findUnique({ where: { shopId }, select: { id: true } });
      if (!owner) {
        const password = generateShopPassword();
        login = { password, hash: await hashPassword(password) };
      }
    }

    if (body.action === 'reconcile') {
      if (typeof body.orderId !== 'string' || !body.orderId.trim()) throw new FinanceError('Choose an order to verify.');
      const order = await prisma.order.findFirst({
        where: { id: body.orderId, shopId },
        include: { shop: { select: { autoPrintEnabled: true, isTestShop: true, simulationEnabled: true } } },
      });
      if (!order?.cashfreeOrderId) throw new FinanceError('This order has no Cashfree order reference.', 404);
      let capture;
      let refunds;
      try {
        const [matching, records] = await Promise.all([
          findCashfreeCapture(order),
          cashfreeOrderRecords<CashfreeRefund>(order.cashfreeOrderId, 'refunds'),
        ]);
        capture = matching;
        refunds = records.flatMap(refund => confirmedRefund(refund) ?? []);
      } catch {
        throw new FinanceError('Cashfree could not verify this order with the configured account. Check the transaction in Cashfree.', 502);
      }
      if (!capture) throw new FinanceError('No unique, successful INR payment matched this order in Cashfree.', 422);
      await recordCashfreePayment(order, capture, refunds);
      return NextResponse.json({ message: 'Payment and refund records verified with Cashfree.' });
    }

    if (body.action === 'preparePayout' && body.scope !== undefined && body.scope !== 'day' && body.scope !== 'balance') {
      throw new FinanceError('Choose a valid payout scope.');
    }

    const result = await prisma.$transaction(async tx => {
      // One financial write per shop at a time prevents duplicate reservations and renewals.
      const [lock] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Shop" WHERE id = ${shopId} FOR UPDATE`;
      if (!lock) throw new FinanceError('Shop not found.', 404);
      const shop = await tx.shop.findUniqueOrThrow({ where: { id: shopId }, select: {
        billingPlan: true, billingDueAt: true, billingAnchorDay: true,
      } });

      if (body.action === 'preparePayout') {
        const through = indiaMidnight(body.day);
        if (!through || through > today) throw new FinanceError('Choose today or an earlier day in IST.');
        const fullBalance = body.scope === 'balance';
        const existing = await tx.shopPayout.findFirst({
          where: { shopId, status: 'PREPARED' }, include: { _count: { select: { items: true } } },
        });
        if (body.replacePayoutId !== undefined) {
          // Never silently expand a reviewed transfer. A stale confirmation must not
          // release a newer reservation or bring back orders that have been paid.
          if (!fullBalance || !existing || existing.id !== body.replacePayoutId || existing.throughDate > through ||
              !await payoutStillValid(tx, shopId, existing)) {
            throw new FinanceError('The reviewed payout changed. Refresh and check its payment history.', 409);
          }
          // A failure to prepare the replacement rolls back this void as well.
          await tx.shopPayout.update({ where: { id: existing.id, shopId, status: 'PREPARED' },
            data: { status: 'VOID', closedBy: admin.id, closedAt: new Date() } });
        } else if (existing) {
          throw new FinanceError('A payout is already open. Refresh and check the existing transfer before sending money.', 409);
        }
        const items = await payoutOrders(tx, shopId, payoutWindow(body.day).end,
          fullBalance ? 10001 : PAYOUT_BATCH_SIZE, body.scope === 'day' ? through : undefined, true);
        if (items.length > 10000) throw new FinanceError('Large balance. Use the shop finance page to settle in smaller batches.', 422);
        if (!items.length) throw new FinanceError('There are no eligible unpaid orders through this date.', 409);
        const amountPaise = items.reduce((sum, item) => sum + item.amountPaise, 0);
        if (!Number.isSafeInteger(amountPaise) || amountPaise < 1 || amountPaise > 2_147_483_647) throw new FinanceError('The payout exceeds the supported batch amount.', 422);
        if ((fullBalance && body.expectedPaise !== String(amountPaise)) || (existing && amountPaise <= existing.amountPaise)) {
          throw new FinanceError('The amount due changed. Refresh balances and review the new amount before transferring.', 409);
        }
        const prepared = await tx.shopPayout.create({ data: {
          shopId, throughDate: through, amountPaise, createdBy: admin.id,
          items: { createMany: { data: items.map(item => ({ orderId: item.id, amountPaise: item.amountPaise })) } },
        }, include: { _count: { select: { items: true } } } });
        if (!await payoutStillValid(tx, shopId, prepared)) {
          throw new FinanceError('An order changed during review. Refresh and check the balance again.', 409);
        }
        return { message: 'Orders locked. Check the amount and recipient before transferring.' };
      }

      if (body.action === 'recordPayout' || body.action === 'voidPayout' || andNotify) {
        if (typeof body.payoutId !== 'string' || !body.payoutId.trim()) throw new FinanceError('Choose a prepared payout.');
        const payout = await tx.shopPayout.findFirst({
          where: { id: body.payoutId, shopId },
          include: { _count: { select: { items: true } } },
        });
        if (!payout) throw new FinanceError('Payout not found.', 404);
        const voiding = body.action === 'voidPayout';
        const reference = normalizeReference(body.reference);
        if (voiding && payout.status === 'VOID') return { message: 'Payout voided.' };
        const alreadyPaid = !voiding && payout.status === 'PAID' && reference !== null && payout.transferReference === reference;
        if (payout.status !== 'PREPARED' && !alreadyPaid) throw new FinanceError('This payout has already been closed.', 409);
        const closed = { closedBy: admin.id, closedAt: new Date() };
        if (voiding) {
          await tx.shopPayout.update({ where: { id: payout.id }, data: { ...closed, status: 'VOID' } });
          return { message: 'Payout voided. Its eligible orders are available again.' };
        }
        const date = indiaMidnight(body.date);
        if (!date || date > today || date < payout.throughDate || !reference || body.confirmAmount !== payout.amountPaise) {
          throw new FinanceError('Check the transfer date, reference and the amount sent.');
        }
        if (alreadyPaid && payout.transferredAt?.getTime() !== +date) {
          throw new FinanceError('The transfer date does not match the recorded payout.', 409);
        }
        if (alreadyPaid && !andNotify) return { message: 'Transfer already recorded.' };
        let receipt;
        if (andNotify) {
          const contact = await tx.shop.findUniqueOrThrow({ where: { id: shopId }, select: {
            name: true, payoutPhone: true, trial: { select: { phone: true } },
          } });
          const phone = normalizeTrialPhone(contact.payoutPhone ?? contact.trial?.phone);
          if (!phone || phone !== body.whatsAppPhone) {
            throw new FinanceError('Check the shop’s WhatsApp number and refresh the payout register.', 409);
          }
          receipt = {
            whatsAppHref: payoutWhatsAppHref(contact.name, phone, {
              ...payout, transferredAt: date, transferReference: reference, orderCount: payout._count.items,
            }),
            paidHref: `/admin?view=payouts&day=${indiaDay(payout.throughDate)}&filter=paid#payout-${payout.id}`,
          };
        }
        if (!alreadyPaid) {
          if (!await payoutStillValid(tx, shopId, payout)) {
            throw new FinanceError('Orders changed or were refunded. Check the bank and payout history before proceeding.', 409);
          }
          // Serialize equivalent UTRs even across shops. Preserve the original formatting for receipts.
          const key = reference.replace(/[^A-Z0-9]/g, '');
          if (key.length < 3) throw new FinanceError('Enter a valid transfer reference.');
          await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${key}))`;
          const duplicate = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "ShopPayout"
            WHERE "transferReference" IS NOT NULL
              AND regexp_replace(upper("transferReference"), '[^A-Z0-9]', '', 'g') = ${key} LIMIT 1`;
          if (duplicate.length) throw new FinanceError('This transfer reference is already recorded.', 409);
          const written = await tx.shopPayout.updateMany({ where: { id: payout.id, shopId, status: 'PREPARED' }, data: {
            ...closed, status: 'PAID', transferReference: reference, transferredAt: date,
          } });
          if (written.count !== 1) throw new FinanceError('Payout already closed. Refresh before continuing.', 409);
        }
        return { message: alreadyPaid ? 'Transfer already recorded.' : 'Bank transfer recorded.', ...receipt };
      }

      if (body.action === 'setPlan') {
        const plan = body.plan;
        const date = indiaMidnight(body.date);
        if (!isShopPlan(plan) || !date) throw new FinanceError('Choose a plan and its first or next payment date.');
        if (shop.billingPlan === 'LIFETIME' && !shop.billingDueAt && plan === 'LIFETIME') {
          throw new FinanceError('This shop already has a paid lifetime plan.', 409);
        }
        if (shop.billingPlan === plan && shop.billingDueAt?.getTime() === +date) return { message: 'Plan already saved.' };
        await tx.shop.update({ where: { id: shopId }, data: { billingPlan: plan, billingDueAt: date, billingAnchorDay: Number(indiaDay(date).slice(-2)) } });
        await tx.shopBillingEntry.create({ data: { shopId, plan, nextDueAt: date, recordedBy: admin.id } });
        return { message: 'Plan and next payment date saved.' };
      }

      if (body.action === 'recordSubscription' || body.action === 'convertTrial') {
        const date = indiaMidnight(body.date);
        const reference = normalizeReference(body.reference);
        if (!date || date > today || !reference) throw new FinanceError('Enter the date received and a unique payment reference.');
        const alreadyRecorded = await tx.shopBillingEntry.findUnique({ where: { reference } });
        if (alreadyRecorded && convertingTrial) {
          throw new FinanceError('This payment reference is already recorded. If the shop was onboarded, manage its login in Shop Finance.', 409);
        }
        if (alreadyRecorded?.shopId === shopId) return { message: 'Subscription payment already recorded.' };
        if (convertingTrial) {
          if (!isShopPlan(body.plan)) throw new FinanceError('Choose a subscription plan.');
          const trial = await tx.shopTrial.findUnique({ where: { shopId }, select: { convertedAt: true } });
          if (!trial || trial.convertedAt) throw new FinanceError('This shop has no trial awaiting conversion.', 409);
        }
        const plan = convertingTrial && isShopPlan(body.plan) ? body.plan : shop.billingPlan;
        const periodStart = convertingTrial ? date : shop.billingDueAt;
        if (!plan || !periodStart || (!convertingTrial && (body.plan !== plan || body.due !== indiaDay(periodStart)))) {
          throw new FinanceError('The shop plan or due date changed. Refresh and review it before recording payment.', 409);
        }
        const periodDay = Number(indiaDay(periodStart).slice(-2));
        const anchorDay = convertingTrial ? periodDay : shop.billingAnchorDay ?? periodDay;
        const nextDueAt = renewalDate(periodStart, plan, anchorDay);
        await tx.shopBillingEntry.create({ data: {
          shopId, plan, amountPaise: SHOP_PLANS[plan].amountPaise, reference, receivedAt: date,
          periodStart, nextDueAt, recordedBy: admin.id,
        } });
        await tx.shop.update({ where: { id: shopId }, data: {
          billingDueAt: nextDueAt,
          ...(convertingTrial ? { billingPlan: plan, billingStartDate: periodStart, billingAnchorDay: anchorDay } : {}),
        } });
        await tx.shopTrial.updateMany({ where: { shopId, convertedAt: null }, data: { convertedAt: new Date() } });
        if (convertingTrial && !login) {
          const owner = await tx.user.findUnique({ where: { shopId }, select: { username: true } });
          if (!owner) throw new FinanceError('The owner login changed. Refresh and try again.', 409);
          return { message: `Client onboarded. The owner keeps the Shop ID ${owner.username} and the password they set in the Windows app.` };
        }
        if (login) {
          const { slug, user: owner } = await tx.shop.findUniqueOrThrow({ where: { id: shopId }, select: {
            slug: true, user: { select: { id: true, username: true, role: true, updatedAt: true } },
          } });
          if ((owner?.username ?? '') !== (body.expectedOwner ?? '')) {
            throw new FinanceError('The owner login changed. Refresh and try again.', 409);
          }
          if (owner) {
            if (owner.role !== 'SHOP_OWNER') throw new FinanceError('The linked account cannot be managed as a shop owner.', 409);
            const updated = await tx.user.updateMany({
              where: { id: owner.id, shopId, role: 'SHOP_OWNER', updatedAt: owner.updatedAt },
              data: { password: login.hash },
            });
            if (!updated.count) throw new FinanceError('The owner login changed. Refresh and try again.', 409);
          }
          const { username } = owner ?? await createShopOwner(tx, shopId, slug, login.hash);
          return {
            message: 'Client onboarded. This shop now appears in Shops & activity.',
            credentials: { username, password: login.password },
          };
        }
        return { message: 'Subscription payment recorded and the billing schedule updated.' };
      }
      throw new FinanceError('Unknown action.');
    }, { timeout: 15000 });
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    if (error instanceof FinanceError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return NextResponse.json({ error: 'This reference is already recorded.' }, { status: 409 });
    }
    console.error('Admin finance write failed', error instanceof Error ? error.name : 'Unknown error');
    return NextResponse.json({ error: 'Could not save this record. Refresh and try again.' }, { status: 500 });
  }
}
