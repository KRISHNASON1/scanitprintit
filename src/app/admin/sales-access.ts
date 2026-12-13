'use server';

import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { revalidatePath } from 'next/cache';
import { getPlatformAdmin } from '@/lib/admin-session';
import { adminShopText } from '@/lib/admin-form-validation';
import { hashPassword } from '@/lib/passwords';
import { prisma } from '@/lib/prisma';
import { DEFAULT_COMMISSION_PAISE } from '@/lib/salesmen';
import { generateSalesPassword, generateSalesUsername, readSalesPassword } from '@/lib/sales-credentials';
import { normalizeTrialPhone } from '@/lib/shop-trial';

type Result = { error?: string; message?: string };

type LoginResult = Result & { created?: { id: string; version: string; username: string } };
const staleLogin = 'The login changed. Refresh and check the current login.';

export async function changeSalesLogin(_: LoginResult, form: FormData): Promise<LoginResult> {
  if (!await getPlatformAdmin()) return { error: 'Sign in as an admin.' };
  const action = form.get('action');
  const newPerson = action === 'newLogin';
  const id = adminShopText(form.get(newPerson ? 'requestId' : 'salespersonId'), 100);
  if (!id || (newPerson && (form.get('salespersonId') != null || !/^[a-f0-9-]{36}$/i.test(id)))) {
    return { error: 'Refresh and choose a salesperson or start a new login.' };
  }
  const previousVersion = adminShopText(form.get('version'), 100);
  try {
    if (action === 'disable' || action === 'reset') {
      if (!previousVersion || form.get('confirm') !== 'yes') return { error: 'Confirm the change to this login.' };
      const where = { salespersonId: id, version: previousVersion };
      if (action === 'disable') {
        if (!(await prisma.salesLogin.deleteMany({ where })).count) return { error: staleLogin };
      } else {
        const version = randomUUID();
        const { password, encryptedPassword } = generateSalesPassword(id, version);
        const data = { version, encryptedPassword, passwordHash: await hashPassword(password) };
        if (!(await prisma.salesLogin.updateMany({ where, data })).count) return { error: staleLogin };
      }
      revalidatePath('/admin');
      return { message: action === 'disable' ? 'Sign-in disabled.' : 'Password replaced. Previous sessions are signed out.' };
    }
    if (!newPerson && action !== 'setup') return { error: 'Choose a valid action.' };
    const name = adminShopText(form.get('name'), 120);
    const phone = normalizeTrialPhone(form.get('phone'));
    if (!name || !/\p{L}/u.test(name) || /[\p{Zl}\p{Zp}]/u.test(name)) return { error: 'Enter a name of up to 120 characters.' };
    if (!phone) return { error: 'Enter a valid Indian mobile number.' };

    const username = generateSalesUsername(name);
    const version = randomUUID();
    const { password, encryptedPassword } = generateSalesPassword(id, version);
    const login = { username, version, encryptedPassword, passwordHash: await hashPassword(password) };
    if (newPerson) {
      await prisma.salesperson.create({ data: { id, name, phone, login: { create: login }, commissionPaise: DEFAULT_COMMISSION_PAISE }, select: { id: true } });
    } else {
      await prisma.$transaction([
        prisma.salesLogin.create({ data: { salespersonId: id, ...login }, select: { salespersonId: true } }),
        prisma.salesperson.update({ where: { id }, data: { name, phone }, select: { id: true } }),
      ]);
    }
    revalidatePath('/admin');
    return { message: 'Login created.', created: { id, version, username } };
  } catch (error) {
    if ((error as { code?: string })?.code === 'P2002') return { error: 'A login already exists. Refresh and review the salesmen list.' };
    return { error: 'Could not save the login. Check the sales credential configuration and try again.' };
  }
}

export async function getSalesCredentials(id: string, version: string) {
  if (!await getPlatformAdmin()) return { error: 'Sign in as an admin.' } as const;
  if (!adminShopText(id, 100) || !adminShopText(version, 100)) return { error: staleLogin } as const;
  try {
    const login = await prisma.salesLogin.findFirst({
      where: { salespersonId: id, version },
      select: { username: true, encryptedPassword: true, salesperson: { select: { name: true, phone: true } } },
    });
    if (!login) return { error: staleLogin } as const;
    if (!login.encryptedPassword) return { error: 'Generate a replacement password to reveal or download this older login.' } as const;
    return { credentials: {
      ...login.salesperson, username: login.username, password: readSalesPassword(login.encryptedPassword, id, version),
    } } as const;
  } catch {
    return { error: 'Could not read these credentials. Check the sales credential configuration.' } as const;
  }
}

export async function assignSalesShops(_: Result, form: FormData): Promise<Result> {
  if (!await getPlatformAdmin()) return { error: 'Sign in as an admin.' };
  const destination = adminShopText(form.get('salespersonId'), 100);
  if (!destination) return { error: 'Choose a salesperson.' };
  const ids = form.getAll('shopId').map(id => adminShopText(id, 100));
  if (!ids.length || ids.length > 100 || new Set(ids).size !== ids.length || ids.includes(null)) {
    return { error: 'Choose 1 to 100 different shops.' };
  }
  const shopIds = ids as string[];
  try {
    const result = await prisma.$transaction(async tx => {
      // Lock in the same order for overlapping edits and payment recording.
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "Shop" WHERE id IN (${Prisma.join(shopIds)}) ORDER BY id FOR UPDATE
      `;
      if (locked.length !== shopIds.length) return { error: 'One or more shops no longer exist. Refresh the list.' };
      const rows = await tx.salesShop.findMany({ where: { shopId: { in: shopIds } } });
      const previous = new Map(rows.map(row => [row.shopId, row.salespersonId]));
      if (shopIds.some(id => (previous.get(id) ?? '') !== form.get('previous-' + id))) {
        return { error: 'An assignment changed. Refresh and review the shops again.' };
      }
      const remove = destination === 'unassigned';
      const changed = shopIds.filter(id => remove ? previous.has(id) : previous.get(id) !== destination);
      if (!changed.length) return { error: 'These shops already have that assignment.' };
      if (changed.some(id => previous.has(id)) && form.get('confirm') !== 'yes') {
        return { error: 'Confirm the change to existing assignments.' };
      }
      if (!remove && !await tx.salesperson.findUnique({ where: { id: destination }, select: { id: true } })) {
        return { error: 'Salesperson not found.' };
      }
      // Only assignment rows change. Paid commission history belongs to the original recipient.
      await tx.salesShop.deleteMany({ where: { shopId: { in: changed } } });
      if (!remove) await tx.salesShop.createMany({ data: changed.map(shopId => ({ shopId, salespersonId: destination })) });
      return { message: changed.length + (changed.length === 1 ? ' shop ' : ' shops ') + (remove ? 'unassigned.' : 'assigned.') };
    });
    if (result.message) revalidatePath('/admin');
    return result;
  } catch {
    return { error: 'Could not apply assignments. Refresh and try again.' };
  }
}
