import { prisma } from '@/lib/prisma';
import { notFound } from 'next/navigation';
import ShopSettingsUI from '@/components/ShopSettingsUI';
import { getSession } from '@/lib/auth';

export default async function ShopSettingsPage({ params }: { params: Promise<{ shopId: string }> }) {
  const { shopId } = await params;
  const session = await getSession();
  if (session?.role !== 'PLATFORM_ADMIN' && (session?.role !== 'SHOP_OWNER' || session.shopId !== shopId)) {
    notFound();
  }
  const shop = await prisma.shop.findUnique({
    where: { id: shopId },
    omit: { payoutPhone: true },
    include: {
      pricingTiers: true
    }
  });

  if (!shop) {
    notFound();
  }

  return <ShopSettingsUI shop={shop} />;
}
