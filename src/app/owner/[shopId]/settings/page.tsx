import { prisma } from '@/lib/prisma';
import { notFound, redirect } from 'next/navigation';
import ShopSettingsUI from '@/components/ShopSettingsUI';
import { getSessionUser } from '@/lib/admin-session';

export default async function ShopSettingsPage({ params }: { params: Promise<{ shopId: string }> }) {
  const { shopId } = await params;
  const user = await getSessionUser();
  if (!user) redirect('/login');
  if (user.role !== 'PLATFORM_ADMIN' && user.shopId !== shopId) notFound();

  const shop = await prisma.shop.findUnique({
    where: { id: shopId },
    select: {
      id: true, name: true, isTestShop: true, autoPrintEnabled: true, simulationEnabled: true,
      pricingTiers: { select: { mode: true, minPages: true, pricePerPage: true } },
    },
  });

  if (!shop) {
    notFound();
  }

  return <ShopSettingsUI shop={shop} />;
}
