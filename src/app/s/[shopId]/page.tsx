import { prisma } from '@/lib/prisma';
import { notFound } from 'next/navigation';
import ShopUploadUI from '@/components/ShopUploadUI';
import { shopOrderAccessSelect } from '@/lib/shop-trial';
import { shopPrintInfo } from '@/lib/shop-print-info';

// Prices change from the shop's Settings at any time; always read them fresh.
export const dynamic = 'force-dynamic';

export default async function ShopPage({ params }: { params: Promise<{ shopId: string }> }) {
  const { shopId } = await params;
  const shop = await prisma.shop.findUnique({
    where: { slug: shopId },
    select: {
      id: true, name: true, ...shopOrderAccessSelect,
      pricingTiers: { select: { mode: true, minPages: true, maxPages: true, pricePerPage: true } },
    },
  });
  if (!shop) notFound();
  return <ShopUploadUI shop={shopPrintInfo(shop)} />;
}
