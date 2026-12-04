import type { Order } from '@prisma/client';
import { after } from 'next/server';
import { prisma } from '@/lib/prisma';
import { deletePrintAssets } from '@/lib/delete-print-assets';

type PrintOrder = Pick<Order, 'id' | 'status' | 'updatedAt' | 'printedAt'>;

export async function completePrint(order: PrintOrder, shopId: string) {
  const now = new Date();
  return prisma.$transaction(async tx => {
    const updated = await tx.order.updateMany({
      where: { id: order.id, shopId, status: order.status, updatedAt: order.updatedAt },
      data: { status: 'PRINTED', printedAt: order.printedAt ?? now },
    });
    if (updated.count === 1) {
      // Persist the purge request with the status change so scheduled cleanup
      // can retry if storage fails or the request ends before the purge runs.
      await tx.file.updateMany({
        where: { orderId: order.id, status: { not: 'EXPIRED' } },
        data: { status: 'EXPIRED', expiresAt: now },
      });
    }
    return updated;
  });
}

export function purgeCompletedPrint(orderId: string) {
  after(async () => {
    const files = await prisma.file.findMany({
      where: {
        orderId, status: 'EXPIRED', order: { status: 'PRINTED' },
        OR: [{ cloudinaryUrl: { not: null } }, { convertedPdfUrl: { not: null } }],
      },
      select: { id: true, cloudinaryUrl: true, convertedPdfUrl: true },
    });
    for (const file of files) {
      try {
        await deletePrintAssets(file);
        await prisma.file.updateMany({
          where: { ...file, orderId, status: 'EXPIRED' },
          data: { cloudinaryUrl: null, convertedPdfUrl: null },
        });
      } catch (error) {
        console.error('Completed print file cleanup will retry', {
          fileId: file.id, errorType: error instanceof Error ? error.name : 'UnknownError',
        });
      }
    }
  });
}
