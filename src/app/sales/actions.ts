'use server';

import { createHmac } from 'node:crypto';
import { cookies, headers } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { networkOf } from '@/lib/client-network';
import { currentSalesAccount } from '@/lib/sales-dashboard';
import { adminShopText } from '@/lib/admin-form-validation';
import { normalizeTrialPhone } from '@/lib/shop-trial';
import { redirect } from 'next/navigation';
import { encrypt } from '@/lib/auth';
import { verifyPassword } from '@/lib/passwords';
import { prisma } from '@/lib/prisma';
import { salesUsername } from '@/lib/salesmen';

export async function signInSales(_: string, form: FormData) {
  const invalid = 'Invalid sales username or password.';
  const username = salesUsername(form.get('username'));
  const password = form.get('password');
  if (!username || typeof password !== 'string' || !password || new TextEncoder().encode(password).length > 72) return invalid;
  try {
    const secret = process.env.JWT_SECRET;
    if (!secret) throw new Error('Missing signing key');
    const source = process.env.PRINT_WEB_HOST === 'cloudflare' ? networkOf((await headers()).get('cf-connecting-ip')) : 'local';
    const key = (value: string) => createHmac('sha256', secret).update('sales-login:' + value).digest('hex');
    const account = key('account:' + username);
    const network = key('network:' + source);
    // Count before verification so parallel attempts cannot bypass the limit.
    const attempts = await prisma.$queryRaw<{ keyHash: string; count: number }[]>`
      INSERT INTO "AgentLoginAttempt" ("keyHash", count, "windowStart")
      VALUES (${account}, 1, timezone('UTC', now())), (${network}, 1, timezone('UTC', now()))
      ON CONFLICT ("keyHash") DO UPDATE SET
        count = CASE WHEN "AgentLoginAttempt"."windowStart" > timezone('UTC', now()) - interval '15 minutes'
          THEN "AgentLoginAttempt".count + 1 ELSE 1 END,
        "windowStart" = CASE WHEN "AgentLoginAttempt"."windowStart" > timezone('UTC', now()) - interval '15 minutes'
          THEN "AgentLoginAttempt"."windowStart" ELSE timezone('UTC', now()) END
      RETURNING "keyHash", count
    `;
    if (attempts.some(row => row.count > (row.keyHash === account ? 10 : 100))) {
      return 'Too many sign-in attempts. Try again in 15 minutes.';
    }
    const login = await prisma.salesLogin.findUnique({
      where: { username }, select: { passwordHash: true, salespersonId: true, version: true },
    });
    if (!login || !await verifyPassword(password, login.passwordHash)) return invalid;
    const token = await encrypt({ role: 'SALESPERSON', salespersonId: login.salespersonId, version: login.version });
    await prisma.agentLoginAttempt.deleteMany({ where: { keyHash: account } });
    (await cookies()).set('printdesk_sales', token, {
      httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/sales', maxAge: 86400,
    });
  } catch {
    return 'Sales sign-in is temporarily unavailable. Try again shortly.';
  }
  redirect('/sales');
}

export async function signOutSales() {
  (await cookies()).set('printdesk_sales', '', { path: '/sales', maxAge: 0 });
  redirect('/sales');
}

type ProfileResult = { error?: string; message?: string };

export async function saveSalesProfile(_: ProfileResult, form: FormData): Promise<ProfileResult> {
  const signedOut = { error: 'Please sign in again to update your profile.' };
  const account = await currentSalesAccount();
  const username = salesUsername(form.get('username'));
  if (!account || !username) return signedOut;
  const name = adminShopText(form.get('name'), 120);
  const phone = normalizeTrialPhone(form.get('phone'));
  if (!name || !/\p{L}/u.test(name)) return { error: 'Enter your name using up to 120 characters.' };
  if (!phone) return { error: 'Enter a valid Indian mobile number.' };
  try {
    // Recheck the login version in the write itself, including after a password reset.
    const { count } = await prisma.salesperson.updateMany({
      where: { ...account, login: { ...account.login, username } }, data: { name, phone },
    });
    if (!count) return signedOut;
    revalidatePath('/sales');
    revalidatePath('/admin');
    return { message: 'Profile saved.' };
  } catch {
    return { error: 'Could not save your profile. Please try again.' };
  }
}
