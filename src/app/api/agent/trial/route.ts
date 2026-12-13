import { createHash, createHmac, randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import { Prisma } from '@prisma/client';
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { defaultShopPricing, normalizeTrialPhone, SHOP_TRIAL_MS, trialPrintsUsed } from '@/lib/shop-trial';
import { encryptTrialPayout, parseTrialPayout } from '@/lib/trial-payout';
import { hashPassword } from '@/lib/passwords';
import { generateShopLoginId } from '@/lib/shop-owner';
import { parseDevice } from '@/lib/shop-devices';

const MAX_NEW_TRIALS_PER_SOURCE = 5;
const unavailable = 'A trial is already linked to these details. Use the original app or contact support.';
const phoneUsed = 'This mobile number already has a free trial. Resume it on the PC where you started it, log in if you have bought a plan, or use another mobile number.';
const trialSelect = {
  phone: true, startedAt: true, endsAt: true, convertedAt: true,
  shop: { select: { id: true, name: true, slug: true, agents: { select: { tokenHash: true } }, user: { select: { username: true } } } },
} satisfies Prisma.ShopTrialSelect;
type Trial = Prisma.ShopTrialGetPayload<{ select: typeof trialSelect }>;

class ShopIdUnavailable extends Error {}

const emailPattern = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/;

async function reply(trial: Trial, token: string, isNew = false) {
  const { id, name, slug } = trial.shop;
  const printsUsed = isNew ? 0 : await trialPrintsUsed(id, prisma);
  return NextResponse.json({
    // loginShopId is the owner's Shop ID for signing in; null for trials started without a password.
    success: true, token, shop: { id, name, slug }, loginShopId: trial.shop.user?.username ?? null,
    trial: { endsAt: trial.endsAt, convertedAt: trial.convertedAt, serverTime: Date.now(), printLimit: null, printsUsed },
  }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(request: Request) {
  const body: { key?: unknown; shopName?: unknown; phone?: unknown; resume?: unknown; payout?: unknown; email?: unknown; address?: unknown; password?: unknown; deviceId?: unknown; deviceName?: unknown } | null = await request.json().catch(() => null);
  const key = body?.key;
  if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key)) {
    return NextResponse.json({ error: 'Reopen the Windows app and try again.' }, { status: 400 });
  }
  if (body?.resume !== undefined && typeof body.resume !== 'boolean') {
    return NextResponse.json({ error: 'Choose whether to start or resume your trial.' }, { status: 400 });
  }
  const resume = body?.resume === true;
  const phone = normalizeTrialPhone(body?.phone);
  const shopName = typeof body?.shopName === 'string' ? body.shopName.trim().replace(/\s+/gu, ' ') : '';
  if (!resume && (!phone || shopName.length < 2 || shopName.length > 100 || /[\p{Cc}\p{Cf}]/u.test(shopName))) {
    return NextResponse.json({ error: 'Enter a shop name and a valid Indian mobile number.' }, { status: 400 });
  }

  const secret = process.env.JWT_SECRET;
  if (!secret) return NextResponse.json({ error: 'Trial signup is temporarily unavailable.' }, { status: 503 });
  const now = new Date();
  const activationHash = createHash('sha256').update(key).digest('hex');
  const token = createHmac('sha256', Buffer.from(key, 'hex')).update('scanitprintit/trial-agent/v1').digest('hex');
  const tokenHash = createHash('sha256').update(token).digest('hex');
  const findTrial = () => prisma.shopTrial.findUnique({ where: { activationHash }, select: trialSelect });
  const canResume = (trial: Trial) => (resume || trial.phone === phone) && trial.shop.agents.some(agent => agent.tokenHash === tokenHash);

  try {
    const previous = await findTrial();
    if (previous) return canResume(previous) ? await reply(previous, token) : NextResponse.json({ error: unavailable }, { status: 409 });
    if (resume) return NextResponse.json({ error: 'No trial is linked to this app yet. Enter your shop details to start.' }, { status: 404 });
    // Older Windows app releases can still start a trial without sending this field.
    const payout = parseTrialPayout(body?.payout);
    if (body?.payout !== undefined && !payout) {
      return NextResponse.json({ error: 'Enter a valid UPI ID or your bank account holder name, account number and IFSC.' }, { status: 400 });
    }
    const payoutDetails = payout ? encryptTrialPayout(payout, activationHash) : null;
    // Windows app 1.1.x and earlier Store builds do not send email or address.
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : null;
    if (body?.email != null && (!email || email.length > 254 || !emailPattern.test(email))) {
      return NextResponse.json({ error: 'Enter a valid email address.' }, { status: 400 });
    }
    const address = typeof body?.address === 'string' ? body.address.trim().replace(/\s+/gu, ' ') : null;
    if (body?.address != null && (!address || address.length < 5 || address.length > 300 || /[\p{Cc}\p{Cf}]/u.test(address))) {
      return NextResponse.json({ error: 'Enter the shop address (5 to 300 characters).' }, { status: 400 });
    }
    // Trials start without a password: the owner creates their Shop ID and password after paying for a plan
    // (POST /api/agent/owner). Windows app builds from before that change still send one here, so it is accepted.
    const password = typeof body?.password === 'string' ? body.password : null;
    if (body?.password != null && (!password || password.length < 8 || Buffer.byteLength(password) > 72)) {
      return NextResponse.json({ error: 'Choose a password of at least 8 characters and at most 72 bytes.' }, { status: 400 });
    }
    // Hash outside the transaction: hosted hashing can take longer than a transaction may stay open.
    const passwordHash = password ? await hashPassword(password) : null;

    // Vercel supplies the original request IP. Keep only a keyed daily fingerprint.
    const origin = process.env.PRINT_WEB_HOST === 'cloudflare'
      ? request.headers.get('cf-connecting-ip')
      : process.env.VERCEL === '1'
        ? request.headers.get('x-vercel-forwarded-for')?.split(',')[0]?.trim()
        : '127.0.0.1';
    if (!origin || !isIP(origin)) return NextResponse.json({ error: 'Trial signup is temporarily unavailable.' }, { status: 503 });
    const sourceHash = createHmac('sha256', secret).update(`trial:${now.toISOString().slice(0, 10)}:${origin}`).digest('hex');
    const slugBase = shopName.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50);
    const trial = await prisma.$transaction(async tx => {
      // Serialize the daily limit for concurrent signup requests from the same network.
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${sourceHash}, 0))::text`;
      const existing = await tx.shopTrial.findUnique({ where: { activationHash }, select: trialSelect });
      if (existing) return existing;
      if (await tx.shopTrial.count({ where: { sourceHash } }) >= MAX_NEW_TRIALS_PER_SOURCE) return null;
      let owner: { create: { username: string; password: string; role: 'SHOP_OWNER' } } | undefined;
      if (passwordHash) {
        let username = '';
        for (let attempt = 0; attempt < 6 && !username; attempt++) {
          const candidate = generateShopLoginId(shopName);
          if (!await tx.user.findUnique({ where: { username: candidate }, select: { id: true } })) username = candidate;
        }
        if (!username) throw new ShopIdUnavailable();
        owner = { create: { username, password: passwordHash, role: 'SHOP_OWNER' } };
      }
      return tx.shopTrial.create({
        data: {
          phone: phone!, activationHash, sourceHash, payoutDetails, email, startedAt: now, endsAt: new Date(+now + SHOP_TRIAL_MS),
          shop: { create: {
            name: shopName, address, slug: `${slugBase || 'shop'}-${randomBytes(6).toString('hex')}`, status: 'ACTIVE', autoPrintEnabled: true,
            pricingTiers: { create: [...defaultShopPricing] },
            agents: { create: { tokenHash, status: 'ONLINE', lastSeenAt: now, ...parseDevice(body) } },
            ...(owner ? { user: owner } : {}),
          } },
        },
        select: trialSelect,
      });
    });
    if (!trial) return NextResponse.json({ error: 'Trial signup limit reached for this connection. Try again later.' }, { status: 429 });
    return canResume(trial) ? await reply(trial, token, +trial.startedAt === +now) : NextResponse.json({ error: unavailable }, { status: 409 });
  } catch (error) {
    // Two signups drew the same Shop ID at once: ask the owner to try again, never "already linked".
    const usernameTaken = error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002' && JSON.stringify(error.meta ?? {}).includes('username');
    if (error instanceof ShopIdUnavailable || usernameTaken) {
      return NextResponse.json({ error: 'Could not create your Shop ID. Please try again.' }, { status: 503 });
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      const previous = await findTrial();
      // Each mobile number gets one free trial; say so plainly rather than "already linked".
      if (!previous && JSON.stringify(error.meta ?? {}).includes('phone')) {
        return NextResponse.json({ error: phoneUsed }, { status: 409 });
      }
      if (previous && canResume(previous)) return await reply(previous, token);
      return NextResponse.json({ error: unavailable }, { status: 409 });
    }
    console.error('Trial signup failed', error instanceof Error ? error.name : undefined);
    return NextResponse.json({ error: 'Could not open a trial. Check your connection and try again.' }, { status: 503 });
  }
}
