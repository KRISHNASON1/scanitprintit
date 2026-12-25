import { createHash, randomBytes } from 'node:crypto';
import { NextResponse } from 'next/server';
import { ATTEMPT_WINDOW_MINUTES, countAttempt, SIGN_IN_LIMITS } from '@/lib/attempt-limits';
import { clientNetwork } from '@/lib/client-network';
import { prisma } from '@/lib/prisma';
import { verifyPassword } from '@/lib/passwords';
import { DeviceLimitReached, linkDevice, parseDevice } from '@/lib/shop-devices';

const invalid = () => NextResponse.json({ error: 'Invalid Shop ID or password.' }, { status: 401 });
const unavailable = () => NextResponse.json({ error: 'Sign-in is temporarily unavailable. Try again shortly.' }, { status: 503 });
const locked = () => NextResponse.json(
  { error: `Too many sign-in attempts. Try again in ${ATTEMPT_WINDOW_MINUTES} minutes.` },
  { status: 429, headers: { 'Retry-After': String(ATTEMPT_WINDOW_MINUTES * 60) } },
);

// Windows agent sign-in for shop owners: Shop ID is the owner's username.
export async function POST(request: Request) {
  const body: { shopId?: unknown; password?: unknown; deviceId?: unknown; deviceName?: unknown; replaceDeviceId?: unknown } | null = await request.json().catch(() => null);
  const username = typeof body?.shopId === 'string' ? body.shopId.trim() : '';
  const password = body?.password;
  if (!username || username.length > 100 || typeof password !== 'string' || !password || password.length > 200) {
    return NextResponse.json({ error: 'Enter your Shop ID and password.' }, { status: 400 });
  }
  const network = clientNetwork(request.headers);
  if (!network) return unavailable();

  try {
    // Counted before checking the password, atomically, so parallel guesses cannot exceed the limits.
    // Locked-out callers never reach the password service.
    const attempt = await countAttempt(prisma, 'sign-in', network, username.toLowerCase(), SIGN_IN_LIMITS);
    if (attempt.blocked || attempt.accountBlocked) return locked();

    const user = await prisma.user.findUnique({
      where: { username },
      select: { password: true, role: true, shop: { select: { id: true, name: true, slug: true } } },
    });
    const valid = user ? await verifyPassword(password, user.password) : false;
    if (!valid || user?.role !== 'SHOP_OWNER' || !user.shop) return invalid();

    const shop = user.shop;
    const token = randomBytes(32).toString('hex');
    const tokenHash = createHash('sha256').update(token).digest('hex');
    // Up to three PCs share a Shop ID. Signing in again on this PC keeps its slot; a fourth PC
    // must choose which signed-in PC it replaces.
    const replaceDeviceId = typeof body?.replaceDeviceId === 'string' ? body.replaceDeviceId : null;
    await prisma.$transaction(tx => linkDevice(tx, shop.id, parseDevice(body), tokenHash, replaceDeviceId));
    await attempt.clear();
    return NextResponse.json({ success: true, token, shop }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    if (error instanceof DeviceLimitReached) {
      return NextResponse.json(
        { error: `${error.message} Choose one to sign out, or sign out on that PC first.`, code: 'DEVICE_LIMIT', devices: error.devices },
        { status: 409, headers: { 'Cache-Control': 'no-store' } },
      );
    }
    console.error('Agent login failed', error instanceof Error ? error.name : undefined);
    return unavailable();
  }
}
