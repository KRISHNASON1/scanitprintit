import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/auth';
import { completePrint, purgeCompletedPrint } from '@/lib/complete-print';

export async function POST(req: NextRequest, { params }: { params: Promise<{ orderId: string }> }) {
  try {
    const session = await getSession();
    const { orderId } = await params;

    if (!session || (session.role !== 'PLATFORM_ADMIN' && session.role !== 'SHOP_OWNER')) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { status } = await req.json();
    if (!status || !['PRINTED', 'CANCELLED', 'AWAITING_APPROVAL', 'PAID_QUEUED', 'NEEDS_ATTENTION', 'PRINTING'].includes(status)) {
      return NextResponse.json({ error: 'Invalid status' }, { status: 400 });
    }

    // Verify order exists and user owns the shop (if not PLATFORM_ADMIN)
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: { shop: true, files: true }
    });

    if (!order) {
      return NextResponse.json({ error: 'Order not found' }, { status: 404 });
    }

    if (session.role !== 'PLATFORM_ADMIN' && session.shopId !== order.shopId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    if (order.status === 'CANCELLED_REFUNDED') {
      return NextResponse.json({ error: 'A refunded order cannot be changed.' }, { status: 409 });
    }

    if (status === 'PAID_QUEUED') {
      if (order.status !== 'NEEDS_ATTENTION' && order.status !== 'AWAITING_APPROVAL') {
        return NextResponse.json({ error: 'This order cannot be requeued in its current state' }, { status: 409 });
      }
      if (!order.files.length || order.files.some(file => file.status === 'EXPIRED' || file.expiresAt <= new Date() || (!file.cloudinaryUrl && !file.convertedPdfUrl))) {
        return NextResponse.json({ error: 'The documents have expired or been removed. Upload them again before printing.' }, { status: 422 });
      }
    }

    const updated = status === 'PRINTED' ? await completePrint(order, order.shopId) : await prisma.order.updateMany({
      where: { id: orderId, status: order.status, updatedAt: order.updatedAt,
        ...(['PAID_QUEUED', 'PRINTING'].includes(status) ? { refunds: { none: {} } } : {}),
      },
      // A requeued order is free for any of the shop's PCs to claim again.
      data: status === 'PAID_QUEUED' ? { status, claimedByAgentId: null } : { status },
    });
    if (updated.count !== 1) return NextResponse.json({ error: 'The order changed. Refresh before trying again.' }, { status: 409 });
    if (status === 'PRINTED') purgeCompletedPrint(orderId);
    const updatedOrder = await prisma.order.findUnique({ where: { id: orderId } });

    return NextResponse.json({ success: true, order: updatedOrder });
  } catch (error) {
    console.error('Update status error:', error);
    return NextResponse.json({ error: 'Failed to update order status' }, { status: 500 });
  }
}
