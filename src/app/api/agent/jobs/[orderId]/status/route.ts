import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAuthenticatedAgent } from '@/lib/agent-auth';
import { completePrint, purgeCompletedPrint } from '@/lib/complete-print';

export async function POST(req: Request, { params }: { params: Promise<{ orderId: string }> }) {
  try {
    const { orderId } = await params;
    const agent = await getAuthenticatedAgent(req);

    if (!agent) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 });
    }

    const { status } = await req.json().catch(() => null) ?? {};
    if (!status || !['PRINTING', 'PRINTED', 'SIMULATED_PRINTED', 'NEEDS_ATTENTION'].includes(status)) {
      return NextResponse.json({ error: 'Invalid status' }, { status: 400 });
    }

    const order = await prisma.order.findFirst({
      where: { id: orderId, shopId: agent.shopId },
      select: { id: true, status: true, updatedAt: true, printedAt: true, claimedByAgentId: true },
    });
    if (!order) {
      return NextResponse.json({ error: 'Order not found' }, { status: 404 });
    }
    if (status === 'PRINTING') {
      // The claim is one conditional update, so when several PCs try at once exactly one wins.
      const updated = await prisma.order.updateMany({
        where: { id: order.id, shopId: agent.shopId, status: 'PAID_QUEUED', refunds: { none: {} } },
        data: { status, claimedByAgentId: agent.id }
      });
      if (updated.count === 0) {
        return NextResponse.json({ error: 'Order is not queued for printing' }, { status: 409 });
      }
    } else if (order.claimedByAgentId && order.claimedByAgentId !== agent.id) {
      // Another PC of this shop claimed the order: only that PC may report its result. This
      // stops a PC that lost the claim race from flagging (and so re-queueing) the order.
      return NextResponse.json({ error: 'Another PC is handling this order.' }, { status: 409 });
    } else if (order.status !== status) {
      // A saved result can arrive after a retry requeued the job or after recovery
      // flagged it. A late update must never reverse a completed or cancelled order.
      if (!['PAID_QUEUED', 'PRINTING', 'NEEDS_ATTENTION'].includes(order.status)) {
        return NextResponse.json({ error: 'This order can no longer receive print updates.' }, { status: 409 });
      }
      const updated = status === 'PRINTED' ? await completePrint(order, agent.shopId) : await prisma.order.updateMany({
        where: { id: order.id, shopId: agent.shopId, status: order.status, updatedAt: order.updatedAt },
        data: { status },
      });
      if (!updated.count) return NextResponse.json({ error: 'The order changed. Please try again.' }, { status: 409 });
    }

    if (status === 'PRINTED') purgeCompletedPrint(order.id);
    return NextResponse.json({ success: true, status });
  } catch (error) {
    console.error('Agent update status error:', error);
    return NextResponse.json({ error: 'Failed to update status' }, { status: 500 });
  }
}
