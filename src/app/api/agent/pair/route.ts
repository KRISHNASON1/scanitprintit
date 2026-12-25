import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import crypto from 'crypto';
import { countAttempt } from '@/lib/attempt-limits';
import { clientNetwork } from '@/lib/client-network';
import { DeviceLimitReached, linkDevice, MAX_SHOP_DEVICES, parseDevice } from '@/lib/shop-devices';

// Six digits can be guessed by brute force, so codes are limited per network and across all networks.
const PAIRING_LIMITS = { here: 10, network: 10, account: 300 };

class InvalidCode extends Error {}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null) ?? {};
    const { code } = body;
    if (typeof code !== 'string' || !/^\d{6}$/.test(code)) {
      return NextResponse.json({ error: 'Enter a six-digit pairing code' }, { status: 400 });
    }
    const network = clientNetwork(req.headers);
    if (!network) return NextResponse.json({ error: 'Pairing is temporarily unavailable. Try again shortly.' }, { status: 503 });
    const attempt = await countAttempt(prisma, 'pairing', network, 'any code', PAIRING_LIMITS);
    if (attempt.blocked || attempt.accountBlocked) {
      return NextResponse.json(
        { error: 'Too many pairing attempts. Try again in 15 minutes, or log in with your Shop ID and password.' },
        { status: 429, headers: { 'Retry-After': '900' } },
      );
    }
    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    // Consuming the code and linking the PC commit together: a full shop keeps its code.
    await prisma.$transaction(async tx => {
      const [claimed] = await tx.$queryRaw<{ shopId: string }[]>`
        DELETE FROM "PairingCode" WHERE code = ${code} AND "expiresAt" > timezone('UTC', now()) RETURNING "shopId"
      `;
      if (!claimed) throw new InvalidCode();
      await linkDevice(tx, claimed.shopId, parseDevice(body), tokenHash);
    });
    return NextResponse.json({ success: true, token }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    if (error instanceof InvalidCode) return NextResponse.json({ error: 'Invalid or expired pairing code' }, { status: 400 });
    if (error instanceof DeviceLimitReached) {
      return NextResponse.json({ error: `This shop is already signed in on ${MAX_SHOP_DEVICES} PCs. Sign out on one of them, then pair this PC.` }, { status: 409 });
    }
    console.error('Agent pair error:', error);
    return NextResponse.json({ error: 'Failed to pair agent' }, { status: 500 });
  }
}
