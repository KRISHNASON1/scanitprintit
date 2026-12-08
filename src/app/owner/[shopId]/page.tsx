import { prisma } from '@/lib/prisma';
import { notFound } from 'next/navigation';
import AdminShopUI from '@/components/AdminShopUI';
import { getSession } from '@/lib/auth';

export const dynamic = 'force-dynamic';

export default async function AdminShopPage({ params }: { params: Promise<{ shopId: string }> }) {
  const { shopId } = await params;
  const session = await getSession();
  if (session?.role !== 'PLATFORM_ADMIN' && (session?.role !== 'SHOP_OWNER' || session.shopId !== shopId)) {
    notFound();
  }

  const shop = await prisma.shop.findUnique({
    where: { id: shopId },
    omit: { payoutPhone: true },
    include: {
      orders: {
        orderBy: { createdAt: 'desc' },
        take: 50,
        include: { files: true },
      },
      agents: { orderBy: { lastSeenAt: 'desc' } },
      pricingTiers: true,
      user: { select: { username: true } },
    },
  });

  if (!shop) notFound();

  return <AdminShopUI shop={shop} userRole={session?.role} />;
}
