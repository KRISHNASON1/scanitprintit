import { NextRequest, NextResponse } from 'next/server';
import type { OrderStatus } from '@prisma/client';
import { getSessionUser } from '@/lib/admin-session';
import { prisma } from '@/lib/prisma';
import { completePrint, purgeCompletedPrint } from '@/lib/complete-print';

// The changes the dashboard buttons make, and the order states each one applies to. An unpaid order is
// in none of them: only a confirmed payment may put it in front of the printer.
const allowedFrom: Record<string, OrderStatus[]> = {
  PAID_QUEUED: ['AWAITING_APPROVAL', 'NEEDS_ATTENTION'],
  PRINTED: ['PRINTING'],
  CANCELLED: ['AWAITING_APPROVAL', 'PAID_QUEUED', 'PRINTING', 'NEEDS_ATTENTION'],
};

export async function POST(req: NextRequest, { params }: { params: Promise<{ orderId: string }> }) {
  try {
    const user = await getSessionUser();
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const { orderId } = await params;

    const { status } = await req.json().catch(() => null) ?? {};
    if (typeof status !== 'string' || !Object.hasOwn(allowedFrom, status)) {
      return NextResponse.json({ error: 'Invalid status' }, { status: 400 });
    }

    // Owners only ever see their own shop's orders.
    const order = await prisma.order.findFirst({
      where: { id: orderId, ...(user.role === 'PLATFORM_ADMIN' ? {} : { shopId: user.shopId ?? '' }) },
      include: { files: true },
    });
    if (!order) return NextResponse.json({ error: 'Order not found' }, { status: 404 });
    if (!allowedFrom[status].includes(order.status)) {
      return NextResponse.json({ error: 'This order cannot be changed that way in its current state. Refresh the page.' }, { status: 409 });
    }
    if (status === 'PAID_QUEUED' && (!order.files.length || order.files.some(file => file.status === 'EXPIRED' || file.expiresAt <= new Date() || (!file.cloudinaryUrl && !file.convertedPdfUrl)))) {
      return NextResponse.json({ error: 'The documents have expired or been removed. Upload them again before printing.' }, { status: 422 });
    }

    const updated = status === 'PRINTED' ? await completePrint(order, order.shopId) : await prisma.order.updateMany({
      where: { id: order.id, status: order.status, updatedAt: order.updatedAt,
        ...(status === 'PAID_QUEUED' ? { refunds: { none: {} } } : {}),
      },
      // A requeued order is free for any of the shop's PCs to claim again.
      data: status === 'PAID_QUEUED' ? { status, claimedByAgentId: null } : { status: 'CANCELLED' },
    });
    if (updated.count !== 1) return NextResponse.json({ error: 'The order changed. Refresh before trying again.' }, { status: 409 });
    if (status === 'PRINTED') purgeCompletedPrint(order.id);

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Update status error:', error);
    return NextResponse.json({ error: 'Failed to update order status' }, { status: 500 });
  }
}
