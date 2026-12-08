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

// Letters and digits that are hard to mix up when read aloud or typed (no 0/o, 1/l/i).
const SHOP_ID_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

// A trial owner's sign-in ID: the shop name, then four random characters, e.g. "sharma-xerox-k7m2".
// Lowercase only, because sign-in matches the username exactly.
export function generateShopLoginId(shopName: string) {
  const full = shopName.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  // Keep at most 20 characters, cutting at a whole word where possible ("sharma-xerox-centre" not "sharma-xerox-cent").
  const lastBreak = full.slice(0, 21).lastIndexOf('-');
  const base = (full.length <= 20 ? full : lastBreak > 0 ? full.slice(0, lastBreak) : full.slice(0, 20)) || 'shop';
  const suffix = Array.from(randomBytes(4), byte => SHOP_ID_ALPHABET[byte % SHOP_ID_ALPHABET.length]).join('');
  return `${base}-${suffix}`;
}

/**
 * Why an owner's chosen password is not strong enough, or null when it is. The Windows app checks the
 * same rules before sending. 72 bytes is bcrypt's limit: anything longer would be cut silently.
 */
export function ownerPasswordProblem(password: unknown, avoid: (string | null | undefined)[] = []) {
  if (typeof password !== 'string' || password.length < 8) return 'Use at least 8 characters.';
  if (Buffer.byteLength(password) > 72) return 'Use a shorter password (at most 72 characters).';
  if (!/\p{L}/u.test(password) || !/\p{N}/u.test(password)) return 'Use both letters and numbers.';
  const lower = password.toLowerCase();
  if (avoid.some(value => value && lower.includes(value.toLowerCase().replace(/\s+/g, '')))) {
    return 'Do not use your shop name or mobile number in the password.';
  }
  return null;
}
