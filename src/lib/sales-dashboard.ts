import { cookies } from 'next/headers';
import { decrypt } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { activeSalesPlan, salesShopSelect, salesTotals } from '@/lib/salesmen';

export async function currentSalesAccount() {
  const token = (await cookies()).get('printdesk_sales')?.value;
  if (!token) return null;
  const session = await decrypt(token);
  if (session?.role !== 'SALESPERSON' || typeof session.salespersonId !== 'string' || !session.salespersonId ||
      typeof session.version !== 'string' || !session.version) return null;
  return { id: session.salespersonId as string, login: { version: session.version as string } };
}

export async function salesDashboard() {
  const account = await currentSalesAccount();
  if (!account) return null;
  const now = new Date();
  const person = await prisma.salesperson.findFirst({
    where: account,
    select: {
      name: true, phone: true, login: { select: { username: true } }, commissionPaise: true,
      shops: {
        orderBy: [{ assignedAt: 'desc' }, { shopId: 'asc' }],
        select: { assignedAt: true, shop: { select: salesShopSelect(now) } },
      },
      commissions: {
        orderBy: { recordedAt: 'desc' },
        select: { amountPaise: true, recordedAt: true, reference: true, shopId: true, shop: { select: { name: true } } },
      },
    },
  });
  if (!person?.login) return null;
  const connected = person.shops.map(({ shop, assignedAt }) => ({ ...shop, activePlan: activeSalesPlan(shop), assignedAt }));
  const { active, pendingPaise, paidPaise } = salesTotals(connected, person);
  return {
    name: person.name, phone: person.phone, username: person.login.username, commissionPaise: person.commissionPaise, activeCount: active.length,
    pendingPaise, paidPaise, payments: person.commissions,
    shops: connected.map(shop => ({
      id: shop.id, name: shop.name, code: shop.user?.username ?? shop.slug,
      assignedAt: shop.assignedAt, plan: shop.activePlan,
      // Never display another salesperson's payment details after a reassignment.
      paid: shop.salesCommission && shop.salesCommission.salespersonId === account.id ? shop.salesCommission.amountPaise : null,
      previouslyPaid: !!shop.salesCommission && shop.salesCommission.salespersonId !== account.id,
    })),
  };
}
