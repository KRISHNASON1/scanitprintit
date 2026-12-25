import { NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/admin-session';
import { prisma } from '@/lib/prisma';

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const params = new URL(request.url).searchParams;
  const shopId = user.role === 'SHOP_OWNER' ? user.shopId : params.get('shopId');
  if (!shopId) return NextResponse.json({ error: 'shopId required' }, { status: 400 });
  const level = params.get('level');
  if (level && !['info', 'warn', 'error'].includes(level)) return NextResponse.json({ error: 'Invalid level' }, { status: 400 });
  const events = await prisma.agentDiagnostic.findMany({
    where: { shopId, ...(params.get('orderId') ? { orderId: params.get('orderId')! } : {}), ...(level ? { level } : {}) },
    orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }], take: 200,
  });
  return NextResponse.json({ success: true, events }, { headers: { 'Cache-Control': 'no-store' } });
}
