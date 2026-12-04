import { prisma } from '@/lib/prisma';
import { notFound } from 'next/navigation';
import ShopUploadUI from '@/components/ShopUploadUI';
import { shopAcceptsOrders, shopOrderAccessSelect, trialState } from '@/lib/shop-trial';

export default async function ShopPage({ params }: { params: Promise<{ shopId: string }> }) {
  const { shopId } = await params;
  const shop = await prisma.shop.findUnique({
    where: { slug: shopId },
    select: {
      id: true, name: true, ...shopOrderAccessSelect,
      pricingTiers: { select: { mode: true, pricePerPage: true } },
    },
  });
  if (!shop) notFound();
  const now = new Date();
  const open = shopAcceptsOrders(shop, now);
  return <ShopUploadUI shop={{
    id: shop.id, name: shop.name, pricingTiers: shop.pricingTiers,
    open, trial: trialState(shop.trial, now),
  }} />;
}
