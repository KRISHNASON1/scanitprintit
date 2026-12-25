import { prisma } from '@/lib/prisma';
import { notFound, redirect } from 'next/navigation';
import AdminShopUI from '@/components/AdminShopUI';
import { getSessionUser } from '@/lib/admin-session';
import { agentIsOnline } from '@/lib/agent-presence';

export const dynamic = 'force-dynamic';

export default async function AdminShopPage({ params }: { params: Promise<{ shopId: string }> }) {
  const { shopId } = await params;
  const user = await getSessionUser();
  if (!user) redirect('/login');
  if (user.role !== 'PLATFORM_ADMIN' && user.shopId !== shopId) notFound();

  // Everything selected here is sent to the browser: no device tokens, payment references or storage locations.
  const shop = await prisma.shop.findUnique({
    where: { id: shopId },
    select: {
      id: true, name: true, slug: true, isTestShop: true, autoPrintEnabled: true, simulationEnabled: true,
      orders: {
        orderBy: { createdAt: 'desc' },
        take: 50,
        select: {
          id: true, orderNumber: true, customerName: true, status: true, pageCount: true, totalAmount: true,
          settings: true, createdAt: true, files: { select: { id: true, originalName: true } },
        },
      },
      agents: { orderBy: { lastSeenAt: 'desc' }, select: { status: true, lastSeenAt: true, selectedPrinter: true } },
      pricingTiers: { select: { mode: true, minPages: true, pricePerPage: true } },
    },
  });

  if (!shop) notFound();

  return <AdminShopUI shop={shop} agentOnline={shop.agents.some(agent => agentIsOnline(agent))} userRole={user.role} />;
}
