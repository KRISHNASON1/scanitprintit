import { randomBytes } from 'node:crypto';
import type { Prisma } from '@prisma/client';

export function generateShopPassword() {
  return randomBytes(18).toString('base64url');
}

export async function createShopOwner(db: Pick<Prisma.TransactionClient, 'user'>, shopId: string, slug: string, passwordHash: string) {
  const taken = await db.user.findUnique({ where: { username: slug }, select: { id: true } });
  const username = taken ? `${slug.slice(0, 90)}-${randomBytes(4).toString('hex')}` : slug;
  return db.user.create({
    data: { shopId, username, password: passwordHash, role: 'SHOP_OWNER' },
    select: { username: true },
  });
}
