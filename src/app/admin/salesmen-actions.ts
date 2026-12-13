'use server';

import { revalidatePath } from 'next/cache';
import { getPlatformAdmin } from '@/lib/admin-session';
import { adminShopText } from '@/lib/admin-form-validation';
import { prisma } from '@/lib/prisma';
import { parsePagePrice } from '@/lib/print-pricing';
import { activeSalesPlan, salesShopSelect } from '@/lib/salesmen';
import { normalizeReference, paise } from '@/lib/shop-finance';

type Result = { error?: string; message?: string };

export async function saveSalesmen(_previous: Result, form: FormData): Promise<Result> {
  try {
    const admin = await getPlatformAdmin();
    if (!admin) return { error: 'Sign in as an admin to manage salesmen.' };
    const action = form.get('action');
    const salespersonId = adminShopText(form.get('salespersonId'), 100);
    let result: Result;

    if (action === 'commission') {
      if (!salespersonId) return { error: 'Choose a salesperson.' };
      const commission = parsePagePrice(form.get('commission'));
      if (commission === null || paise(commission) > 2_147_483_647) return { error: 'Enter a valid commission in rupees with up to two decimal places.' };
      const { count } = await prisma.salesperson.updateMany({
        where: { id: salespersonId }, data: { commissionPaise: paise(commission) },
      });
      if (!count) return { error: 'Salesperson not found. Refresh and try again.' };
      result = { message: 'Commission updated.' };
    } else if (action === 'record') {
      const shopId = adminShopText(form.get('shopId'), 100);
      if (!shopId) return { error: 'Choose a shop.' };
      if (!salespersonId) return { error: 'Choose a salesperson.' };
      const reference = normalizeReference(form.get('reference'));
      if (!reference) return { error: 'Enter the bank transfer reference or UTR.' };

      result = await prisma.$transaction(async tx => {
        const [shop] = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Shop" WHERE "id" = ${shopId} FOR UPDATE`;
        if (!shop) return { error: 'Shop not found. Refresh and try again.' };
        const assignment = await tx.salesShop.findUnique({ where: { shopId }, include: {
          salesperson: { select: { commissionPaise: true } }, shop: { select: salesShopSelect(new Date()) },
        } });
        if (!assignment || assignment.salespersonId !== salespersonId) return { error: 'The shop assignment changed. Refresh and try again.' };
        if (assignment.shop.salesCommission) return { error: 'A commission for this shop has already been recorded.' };
        if (!activeSalesPlan(assignment.shop)) return { error: 'This shop needs an active paid subscription before you can record a commission.' };
        const amountPaise = assignment.salesperson.commissionPaise;
        if (amountPaise <= 0 || String(amountPaise) !== form.get('expectedPaise')) {
          return { error: 'The commission amount changed. Refresh and check the current amount.' };
        }
        await tx.salesCommission.create({ data: { shopId, salespersonId: assignment.salespersonId, amountPaise, reference: reference!, recordedBy: admin.id } });
        return { message: 'Commission payment recorded.' };
      });
    } else {
      return { error: 'Choose a valid action.' };
    }
    if (result.message) revalidatePath('/admin');
    return result;
  } catch (error) {
    console.error('Salesmen update failed', error instanceof Error ? error.name : 'Unknown error');
    return { error: 'Could not save the change. Try again.' };
  }
}
