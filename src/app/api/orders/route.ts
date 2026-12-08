import { randomBytes } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { readPrintUpload, type PreparedPrint } from '@/lib/print-upload-ticket';
import { priceFor } from '@/lib/print-pricing';
import { shopAcceptsOrders, shopOrderAccessSelect, shopOrderClosedMessage, trialPrintLimit, trialPrintsUsed, trialState } from '@/lib/shop-trial';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const error = (message: string, status: number) => NextResponse.json({ error: message }, { status });

export async function POST(request: Request) {
  try {
    const { shopId, orderId, receipts, printMode, sides, copies } = await request.json();
    if (typeof shopId !== 'string' || typeof orderId !== 'string' || !uuid.test(orderId) ||
        !Array.isArray(receipts) || receipts.length === 0 ||
        !Number.isSafeInteger(copies) || copies < 1) {
      return error('Check your files and print settings, then try again.', 400);
    }

    const files = await Promise.all(receipts.map(token => readPrintUpload<PreparedPrint>('ready', token)));
    if (files.some(file => !file || file.shopId !== shopId || file.expiresAt <= Date.now())) {
      return error('An upload expired. Please add the file again.', 422);
    }
    const ready = files as PreparedPrint[];
    const fileIds = new Set(ready.map(file => file.id));
    if (fileIds.size !== ready.length) return error('Each upload can only be used once per order.', 400);

    const findPrevious = async () => {
      const previous = await prisma.order.findUnique({
        where: { id: orderId },
        select: { id: true, shopId: true, orderNumber: true, totalAmount: true, files: { select: { id: true } } },
      });
      return previous && previous.shopId === shopId && previous.files.length === fileIds.size &&
        previous.files.every(file => fileIds.has(file.id)) ? previous : null;
    };
    const respond = (order: { id: string; orderNumber: string; totalAmount: number }) =>
      NextResponse.json({ success: true, orderId: order.id, orderNumber: order.orderNumber, totalAmount: order.totalAmount });

    const previous = await findPrevious();
    if (previous) return respond(previous);

    const shop = await prisma.shop.findUnique({ where: { id: shopId }, select: { ...shopOrderAccessSelect, autoPrintEnabled: true, pricingTiers: true } });
    const now = new Date();
    if (!shop || !shopAcceptsOrders(shop, now)) return error(shopOrderClosedMessage, 409);
    const trialPrint = trialState(shop.trial, now) === 'active';

    const mode = printMode === 'COLOR' ? 'COLOR' : 'BW';
    const layout = sides === 'DOUBLE' ? 'DOUBLE' : 'SINGLE';
    const pageCount = ready.reduce((pages, file) => pages + file.pages, 0) * copies;
    if (!Number.isSafeInteger(pageCount) || pageCount < 1 || pageCount > 2_147_483_647) {
      return error('Choose fewer copies or split the files into separate orders.', 400);
    }
    // Bulk rates apply to the whole order once its page count is reached.
    const price = priceFor(shop.pricingTiers, mode, pageCount);
    const totalAmount = trialPrint ? 0 : Math.round(pageCount * price.pricePerPage * 100) / 100;
    // Use the existing print queue so installed agents can process trial jobs.
    const status = trialPrint ? (shop.autoPrintEnabled ? 'PAID_QUEUED' : 'AWAITING_APPROVAL') : 'AWAITING_PAYMENT';

    const data = {
      id: orderId, orderNumber: randomBytes(4).toString('hex').toUpperCase(),
      shopId, status, pageCount, printSubtotal: totalAmount, totalAmount,
      settings: { mode, sides: layout, copies, ...(trialPrint ? { trialPrint } : {
        pricePerPage: price.pricePerPage, ...(price.bulk ? { basePricePerPage: price.basePrice, bulkFromPages: price.bulk.minPages } : {}),
      }) },
      files: { create: ready.map(file => ({
        id: file.id, originalName: file.originalName, cloudinaryUrl: file.storage,
        expiresAt: new Date(file.expiresAt),
      })) },
    } satisfies Prisma.OrderUncheckedCreateInput;
    const printLimit = trialPrint && shop.trial ? trialPrintLimit(shop.trial) : null;

    const created = await (printLimit === null
      ? prisma.order.create({ data }).then(order => ({ order }))
      : prisma.$transaction(async tx => {
        // Serialize trial orders per shop so concurrent uploads cannot exceed the page limit.
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${shopId}, 0))::text`;
        const used = await trialPrintsUsed(shopId, tx);
        if (used + pageCount > printLimit) return { used };
        return { order: await tx.order.create({ data }) };
      })
    ).catch(async (cause: unknown) => {
      if (!cause || typeof cause !== 'object' || !('code' in cause) || cause.code !== 'P2002') throw cause;
      return { order: await findPrevious() };
    });

    if ('used' in created && created.used !== undefined) {
      return error(`Free trial print limit reached (${Math.min(created.used, printLimit!)} of ${printLimit} prints used).`, 409);
    }
    return created.order ? respond(created.order) : error('These files were already used in another order. Add them again to start a new one.', 409);
  } catch (cause) {
    console.error('Order creation failed', { errorType: cause instanceof Error ? cause.name : undefined });
    return error('The order could not be created. Please try again.', 500);
  }
}
