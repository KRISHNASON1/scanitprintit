import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAuthenticatedAgent } from '@/lib/agent-auth';
import { parseDiagnosticEvent } from '@/lib/diagnostic-events';
import type { Prisma } from '@prisma/client';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  try {
    const agent = await getAuthenticatedAgent(request);
    if (!agent) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const raw = await request.text();
    if (Buffer.byteLength(raw) > 256 * 1024) return NextResponse.json({ error: 'Batch too large' }, { status: 413 });
    let events;
    try {
      const body = JSON.parse(raw);
      if (!Array.isArray(body.events) || !body.events.length || body.events.length > 100) throw new Error('Expected 1–100 events');
      events = body.events.map((event: unknown) => parseDiagnosticEvent(event));
    } catch {
      return NextResponse.json({ error: 'Invalid diagnostic batch' }, { status: 400 });
    }
    await prisma.agentDiagnostic.createMany({
      data: events.map((event: ReturnType<typeof parseDiagnosticEvent>) => ({
        ...event, data: event.data as Prisma.InputJsonValue, agentId: agent.id, shopId: agent.shopId,
      })),
      skipDuplicates: true,
    });
    return NextResponse.json({ success: true, accepted: events.map((event: ReturnType<typeof parseDiagnosticEvent>) => event.id) }, {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (error) {
    console.error('Agent diagnostics storage failed:', error instanceof Error ? error.name : 'Unknown error');
    return NextResponse.json({ error: 'Diagnostics unavailable; keep the local queue and retry' }, { status: 503 });
  }
}
