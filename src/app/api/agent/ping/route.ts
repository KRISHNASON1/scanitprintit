import { NextResponse } from 'next/server';
import { agentTokenHash } from '@/lib/agent-auth';
import { prisma } from '@/lib/prisma';

export async function GET(request: Request) {
  const now = new Date();
  const tokenHash = agentTokenHash(request);
  if (tokenHash) {
    try {
      // The desktop app pings during long prints too, when it cannot poll the queue.
      await prisma.agent.updateMany({
        where: { tokenHash, OR: [{ status: 'OFFLINE' }, { lastSeenAt: { lt: new Date(+now - 30_000) } }] },
        data: { lastSeenAt: now, status: 'ONLINE' },
      });
    } catch (error) {
      console.error('Agent check-in failed', error);
      return NextResponse.json({ error: 'Check-in unavailable' }, { status: 503 });
    }
  }
  return NextResponse.json({ ok: true, ts: +now }, { headers: { 'Cache-Control': 'private, no-store' } });
}
