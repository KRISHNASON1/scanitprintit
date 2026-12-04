import { prisma } from '@/lib/prisma';
import { notFound } from 'next/navigation';
import CheckoutUI, { type PrintOrderView } from '@/components/CheckoutUI';
import { shopAcceptsOrders, shopOrderAccessSelect, trialState } from '@/lib/shop-trial';

export const dynamic = 'force-dynamic';

export default async function OrderPage({ params }: { params: Promise<{ orderId: string }> }) {
  const { orderId } = await params;
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      id: true, orderNumber: true, customerName: true, status: true, pageCount: true,
      totalAmount: true, settings: true, shop: { select: { name: true, slug: true, ...shopOrderAccessSelect } },
      files: { select: { id: true, originalName: true, expiresAt: true, status: true } },
    },
  });
  if (!order) notFound();
  const now = new Date();
  const expired = order.status === 'AWAITING_PAYMENT' && order.files.some(file => file.expiresAt <= now || file.status === 'EXPIRED');
  const trialPrint = !!order.settings && typeof order.settings === 'object' && !Array.isArray(order.settings) && order.settings.trialPrint === true;
  let paymentPauseReason: string | undefined;
  if (!shopAcceptsOrders(order.shop, now)) {
    paymentPauseReason = 'This shop has paused new payments.';
  } else if (trialState(order.shop.trial, now) === 'active') {
    paymentPauseReason = 'No payment is required during the free trial. Start a new order to print for free.';
  } else if (!process.env.CASHFREE_APP_ID || !process.env.CASHFREE_SECRET_KEY) {
    paymentPauseReason = 'Online checkout is temporarily unavailable. Ask the shop owner about placing your order.';
  }

  const view: PrintOrderView = {
    ...order, status: expired ? 'EXPIRED' : order.status,
    shop: { name: order.shop.name, slug: order.shop.slug },
    trialPrint,
    paymentPauseReason,
    settings: order.settings as PrintOrderView['settings'],
    files: order.files.map(({ id, originalName }) => ({ id, originalName })),
  };
  return <CheckoutUI order={view} />;
}
