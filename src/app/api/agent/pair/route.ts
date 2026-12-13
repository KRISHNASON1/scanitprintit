import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import crypto from 'crypto';
import { DeviceLimitReached, linkDevice, MAX_SHOP_DEVICES, parseDevice } from '@/lib/shop-devices';

class InvalidCode extends Error {}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null) ?? {};
    const { code } = body;
    if (typeof code !== 'string' || !/^\d{6}$/.test(code)) {
      return NextResponse.json({ error: 'Enter a six-digit pairing code' }, { status: 400 });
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
