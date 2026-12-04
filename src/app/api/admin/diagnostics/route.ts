import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { prisma } from '@/lib/prisma';

export async function GET(request: Request) {
  const session = await getSession();
  if (!session || !['PLATFORM_ADMIN', 'SHOP_OWNER'].includes(session.role)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const params = new URL(request.url).searchParams;
  const shopId = session.role === 'SHOP_OWNER' ? session.shopId : params.get('shopId');
  if (!shopId) return NextResponse.json({ error: 'shopId required' }, { status: 400 });
  const level = params.get('level');
  if (level && !['info', 'warn', 'error'].includes(level)) return NextResponse.json({ error: 'Invalid level' }, { status: 400 });
  const events = await prisma.agentDiagnostic.findMany({
    where: { shopId, ...(params.get('orderId') ? { orderId: params.get('orderId')! } : {}), ...(level ? { level } : {}) },
    orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }], take: 200,
  });
  return NextResponse.json({ success: true, events }, { headers: { 'Cache-Control': 'no-store' } });
}
