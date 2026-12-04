import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { agentTokenHash } from '@/lib/agent-auth';
import { printDownloadUrl } from '@/lib/print-download';
import { signPrintBlobGet, storedPrintBlobPath } from '@/lib/print-blob';
import { signPrintR2Get, storedPrintR2Path } from '@/lib/print-r2';

async function signedDocument(source: string | null, expiresAt: Date, status: string) {
  if (!source || status === 'EXPIRED' || expiresAt.getTime() <= Date.now()) return null;
  const r2Path = storedPrintR2Path(source);
  if (r2Path) return signPrintR2Get(r2Path, expiresAt.getTime());
  const pathname = storedPrintBlobPath(source);
  return pathname ? signPrintBlobGet(pathname, expiresAt.getTime()) : printDownloadUrl(source, expiresAt);
}

export async function GET(req: NextRequest) {
  try {
    const tokenHash = agentTokenHash(req);
    if (!tokenHash) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // Find agent by token
    const agent = await prisma.agent.findFirst({
      where: { tokenHash },
      include: { shop: { select: { isTestShop: true, simulationEnabled: true } } }
    });

    if (!agent) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 });
    }

    const now = new Date();
    const updateBefore = new Date(+now - 60_000);
    if (agent.status !== 'ONLINE' || agent.lastSeenAt < updateBefore) {
      await prisma.agent.updateMany({
        where: { id: agent.id, tokenHash, OR: [{ status: 'OFFLINE' }, { lastSeenAt: { lt: updateBefore } }] },
        data: { lastSeenAt: now, status: 'ONLINE' }
      });
    }

    // Only queued jobs belonging to this paired shop may be downloaded.
    const jobs = await prisma.order.findMany({
      where: {
        shopId: agent.shopId,
        status: 'PAID_QUEUED', 
        refunds: { none: {} },
      },
      include: {
        files: true,
      },
      take: 1, // Process one job at a time
      orderBy: { createdAt: 'asc' }
    });

    const jobsWithSimulationFlag = await Promise.all(jobs.map(async job => ({
      ...job,
      files: await Promise.all(job.files.map(async file => ({
        ...file,
        refreshDownload: /^(blob|r2):print-jobs\//.test(file.convertedPdfUrl || file.cloudinaryUrl || ''),
        cloudinaryUrl: await signedDocument(file.cloudinaryUrl, file.expiresAt, file.status),
        convertedPdfUrl: await signedDocument(file.convertedPdfUrl, file.expiresAt, file.status),
      }))),
      simulationEnabled: agent.shop.isTestShop && agent.shop.simulationEnabled,
    })));

    return NextResponse.json({ success: true, jobs: jobsWithSimulationFlag }, {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (error) {
    console.error('Agent poll error:', error);
    return NextResponse.json({ error: 'Failed to fetch jobs' }, { status: 500 });
  }
}
