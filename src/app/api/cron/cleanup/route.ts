import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { deletePrintAssets } from '@/lib/delete-print-assets';

// Workers allow a limited number of outgoing requests per run (50 on the free plan) and each file needs
// one, so a run takes a small batch and the next hourly run continues.
const FILES_PER_RUN = 40;

export async function GET(req: NextRequest) {
  try {
    // Basic auth check for the cron endpoint (Vercel sets this header)
    const authHeader = req.headers.get('authorization');
    const cronSecret = process.env.CRON_SECRET;
    
    if (!cronSecret) return NextResponse.json({ error: 'Cleanup is not configured' }, { status: 503 });
    if (authHeader !== `Bearer ${cronSecret}`) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const now = new Date();

    // Preserve the metadata explaining why an old order cannot be retried.
    // Avoid removing a document while the agent is processing the order.
    // A print left unfinished for a full day needs operator review, never an automatic reprint.
    await prisma.order.updateMany({
      where: { status: 'PRINTING', updatedAt: { lt: new Date(now.getTime() - 24 * 60 * 60 * 1000) } },
      data: { status: 'NEEDS_ATTENTION' },
    });

    // Diagnostics use receipt time, so an incorrect Windows clock cannot defeat retention.
    await prisma.agentDiagnostic.deleteMany({ where: { receivedAt: { lt: new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000) } } });
    // Agent sign-in lockouts last 15 minutes; older failure counters are no longer needed.
    await prisma.agentLoginAttempt.deleteMany({ where: { windowStart: { lt: new Date(now.getTime() - 24 * 60 * 60 * 1000) } } });

    // 1. Find expired uploads, excluding active printing. Every attempt touches its order, so files that
    // keep failing move behind the others instead of blocking them. Uploads from before the move to R2
    // can only be deleted by a deployment that still has the Cloudinary keys.
    const expiredFiles = await prisma.file.findMany({
      where: {
        expiresAt: { lt: now },
        OR: process.env.CLOUDINARY_API_SECRET
          ? [{ cloudinaryUrl: { not: null } }, { convertedPdfUrl: { not: null } }]
          : [{ cloudinaryUrl: { startsWith: 'r2:' } }, { cloudinaryUrl: { startsWith: 'blob:' } }],
        order: { status: { not: 'PRINTING' } },
      },
      orderBy: { order: { updatedAt: 'asc' } },
      take: FILES_PER_RUN,
    });

    if (expiredFiles.length === 0) {
      return NextResponse.json({ success: true, message: 'No files to clean up' });
    }

    let deletedCount = 0;
    let failedCount = 0;

    // 2. Delete from print storage
    for (const file of expiredFiles) {
      try {
        // Claim expiry before deleting the upload. Updating the order timestamp
        // invalidates concurrent Retry requests that read the older documents.
        const canExpire = await prisma.$transaction(async tx => {
          const order = await tx.order.findUnique({ where: { id: file.orderId } });
          if (!order || order.status === 'PRINTING') return false;
          const claim = await tx.order.updateMany({
            where: { id: order.id, status: order.status, updatedAt: order.updatedAt },
            data: { status: ['PAID_QUEUED', 'AWAITING_APPROVAL'].includes(order.status) ? 'NEEDS_ATTENTION' : order.status, updatedAt: new Date() },
          });
          if (!claim.count) return false;
          await tx.file.update({ where: { id: file.id }, data: { status: 'EXPIRED' } });
          return true;
        });
        if (!canExpire) continue;
        await deletePrintAssets(file);
        // Remove the download location, retain an expiry marker for recovery. Saved per file, so a run
        // that stops early keeps its progress.
        await prisma.file.updateMany({ where: { id: file.id }, data: { status: 'EXPIRED', cloudinaryUrl: null, convertedPdfUrl: null } });
        deletedCount++;
      } catch (err) {
        console.error(`Failed to delete file ${file.id} from print storage:`, err);
        failedCount++;
      }
    }

    return NextResponse.json({
      success: true,
      deleted: deletedCount,
      failed: failedCount
    });

  } catch (error) {
    console.error('Cron cleanup error:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
