import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { randomInt } from 'node:crypto';

import { getSession } from '@/lib/auth';

export async function POST(req: NextRequest) {
  try {
    const session = await getSession();
    const { shopId } = await req.json().catch(() => null) ?? {};

    if (typeof shopId !== 'string' || !shopId) {
      return NextResponse.json({ error: 'Shop ID required' }, { status: 400 });
    }

    if (!session || (session.role !== 'PLATFORM_ADMIN' && session.shopId !== shopId)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const code = randomInt(100000, 1000000).toString();
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

    await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "Shop" WHERE id = ${shopId} FOR UPDATE`;
      await tx.pairingCode.deleteMany({ where: { shopId } });
      await tx.pairingCode.create({ data: { code, shopId, expiresAt } });
    });

    return NextResponse.json({ success: true, code }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('Error generating pairing code:', error);
    return NextResponse.json({ error: 'Failed to generate code' }, { status: 500 });
  }
}
