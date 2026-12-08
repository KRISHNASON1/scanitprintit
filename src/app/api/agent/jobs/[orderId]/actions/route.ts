import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAuthenticatedAgent } from '@/lib/agent-auth';

export async function POST(request: Request, context: { params: Promise<{ orderId: string }> }) {
  try {
    const agent = await getAuthenticatedAgent(request);
    if (!agent) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const { orderId } = await context.params;
    const { action } = await request.json();
    if (!['approve', 'retry', 'cancel'].includes(action)) return NextResponse.json({ error: 'Invalid action' }, { status: 400 });
    const order = await prisma.order.findFirst({ where: { id: orderId, shopId: agent.shopId }, include: { files: true } });
    if (!order) return NextResponse.json({ error: 'Order not found' }, { status: 404 });
    const allowed = action === 'approve' ? ['AWAITING_APPROVAL']
      : action === 'retry' ? ['NEEDS_ATTENTION'] : ['NEEDS_ATTENTION', 'PAID_QUEUED', 'AWAITING_APPROVAL'];
    if (!allowed.includes(order.status)) return NextResponse.json({ error: 'This order cannot be changed while printing or after completion.' }, { status: 409 });
    if (action !== 'cancel' && (!order.files.length || order.files.some(file => file.status === 'EXPIRED' || file.expiresAt <= new Date() || (!file.convertedPdfUrl && !file.cloudinaryUrl)))) {
      return NextResponse.json({ error: 'The documents have expired or been removed. Ask the customer to upload them again.' }, { status: 422 });
    }
    const updated = await prisma.order.updateMany({
      where: { id: order.id, shopId: agent.shopId, status: order.status, updatedAt: order.updatedAt,
        ...(action !== 'cancel' ? { refunds: { none: {} } } : {}),
      },
      // Requeued orders are free for any PC to claim again.
      data: { status: action === 'cancel' ? 'CANCELLED' : 'PAID_QUEUED', claimedByAgentId: null },
    });
    if (updated.count !== 1) return NextResponse.json({ error: 'The order changed. Refresh before trying again.' }, { status: 409 });
    return NextResponse.json({ success: true });
  } catch {
    return NextResponse.json({ error: 'Could not update the order' }, { status: 500 });
  }
}
