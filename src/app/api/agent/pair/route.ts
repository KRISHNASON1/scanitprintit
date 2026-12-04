import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import crypto from 'crypto';

export async function POST(req: NextRequest) {
  try {
    const { code } = await req.json().catch(() => null) ?? {};
    if (typeof code !== 'string' || !/^\d{6}$/.test(code)) {
      return NextResponse.json({ error: 'Enter a six-digit pairing code' }, { status: 400 });
    }
    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    // A single statement consumes the code and pairs the app together.
    const paired = await prisma.$queryRaw<{ id: string }[]>`
      WITH claimed AS (
        DELETE FROM "PairingCode" WHERE code = ${code} AND "expiresAt" > now()
        RETURNING "shopId"
      )
      INSERT INTO "Agent" (id, "shopId", "tokenHash", status, "lastSeenAt")
      SELECT ${crypto.randomUUID()}, "shopId", ${tokenHash}, 'ONLINE'::"AgentStatus", now() FROM claimed
      ON CONFLICT ("shopId") DO UPDATE
      SET "tokenHash" = EXCLUDED."tokenHash", status = EXCLUDED.status, "lastSeenAt" = EXCLUDED."lastSeenAt"
      RETURNING id
    `;

    if (!paired.length) return NextResponse.json({ error: 'Invalid or expired pairing code' }, { status: 400 });
    return NextResponse.json({ success: true, token }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('Agent pair error:', error);
    return NextResponse.json({ error: 'Failed to pair agent' }, { status: 500 });
  }
}
