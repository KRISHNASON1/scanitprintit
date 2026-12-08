import { createHash, createHmac, randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { verifyPassword } from '@/lib/passwords';
import { DeviceLimitReached, linkDevice, parseDevice } from '@/lib/shop-devices';

const MAX_ATTEMPTS = 10;
const WINDOW_MINUTES = 15;
const invalid = () => NextResponse.json({ error: 'Invalid Shop ID or password.' }, { status: 401 });
const unavailable = () => NextResponse.json({ error: 'Sign-in is temporarily unavailable. Try again shortly.' }, { status: 503 });
const locked = () => NextResponse.json(
  { error: `Too many sign-in attempts. Try again in ${WINDOW_MINUTES} minutes.` },
  { status: 429, headers: { 'Retry-After': String(WINDOW_MINUTES * 60) } },
);

// Windows agent sign-in for shop owners: Shop ID is the owner's username.
export async function POST(request: Request) {
  const body: { shopId?: unknown; password?: unknown; deviceId?: unknown; deviceName?: unknown; replaceDeviceId?: unknown } | null = await request.json().catch(() => null);
  const username = typeof body?.shopId === 'string' ? body.shopId.trim() : '';
  const password = body?.password;
  if (!username || username.length > 100 || typeof password !== 'string' || !password || password.length > 200) {
    return NextResponse.json({ error: 'Enter your Shop ID and password.' }, { status: 400 });
  }

  const secret = process.env.JWT_SECRET;
  if (!secret) return unavailable();
  // Keep only a keyed daily fingerprint of the caller's network, as the trial signup does.
  const origin = process.env.PRINT_WEB_HOST === 'cloudflare'
    ? request.headers.get('cf-connecting-ip')
    : process.env.VERCEL === '1'
      ? request.headers.get('x-vercel-forwarded-for')?.split(',')[0]?.trim()
      : '127.0.0.1';
  if (!origin || !isIP(origin)) return unavailable();
  const day = new Date().toISOString().slice(0, 10);
  const keyHash = createHmac('sha256', secret).update(`agent-login:${day}:${origin}:${username.toLowerCase()}`).digest('hex');

  try {
    // Count the attempt before checking the password, atomically, so parallel guesses cannot exceed the limit.
    const [attempt] = await prisma.$queryRaw<{ count: number }[]>`
      INSERT INTO "AgentLoginAttempt" ("keyHash", count, "windowStart") VALUES (${keyHash}, 1, timezone('UTC', now()))
      ON CONFLICT ("keyHash") DO UPDATE SET
        count = CASE WHEN "AgentLoginAttempt"."windowStart" > timezone('UTC', now()) - make_interval(mins => ${WINDOW_MINUTES}::int)
          THEN "AgentLoginAttempt".count + 1 ELSE 1 END,
        "windowStart" = CASE WHEN "AgentLoginAttempt"."windowStart" > timezone('UTC', now()) - make_interval(mins => ${WINDOW_MINUTES}::int)
          THEN "AgentLoginAttempt"."windowStart" ELSE timezone('UTC', now()) END
      RETURNING count
    `;
    // Locked-out callers never reach the password service.
    if (!attempt || attempt.count > MAX_ATTEMPTS) return locked();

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
    await prisma.agentLoginAttempt.deleteMany({ where: { keyHash } });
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
