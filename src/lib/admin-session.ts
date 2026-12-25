import { createHash } from 'node:crypto';
import { getSession } from './auth';
import { prisma } from './prisma';

/** Ties a session to the password it was opened with, so changing the password ends it. */
export function passwordStamp(passwordHash: string) {
  return createHash('sha256').update(passwordHash).digest('base64url').slice(0, 22);
}

/**
 * The signed-in website account, checked against the database. The cookie alone is not enough: deleted
 * accounts, changed roles and replaced passwords must stop working at once, not when the cookie expires.
 */
export async function getSessionUser() {
  const session = await getSession();
  if (typeof session?.userId !== 'string' || typeof session.role !== 'string') return null;
  const user = await prisma.user.findFirst({
    where: { id: session.userId, role: session.role },
    select: { id: true, username: true, role: true, shopId: true, password: true },
  });
  if (!user || session.passwordStamp !== passwordStamp(user.password)) return null;
  return { id: user.id, username: user.username, role: user.role, shopId: user.shopId };
}

export async function getPlatformAdmin() {
  const user = await getSessionUser();
  return user?.role === 'PLATFORM_ADMIN' ? { id: user.id, username: user.username } : null;
}

/** The signed-in account if it may manage this shop: its owner, or a platform admin. */
export async function getShopManager(shopId: string) {
  const user = await getSessionUser();
  return user && (user.role === 'PLATFORM_ADMIN' || user.shopId === shopId) ? user : null;
}
