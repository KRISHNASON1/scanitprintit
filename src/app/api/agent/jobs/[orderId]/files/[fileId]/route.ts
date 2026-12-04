import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAuthenticatedAgent } from '@/lib/agent-auth';
import { signPrintBlobGet, storedPrintBlobPath } from '@/lib/print-blob';
import { signPrintR2Get, storedPrintR2Path } from '@/lib/print-r2';

export async function GET(request: Request, { params }: { params: Promise<{ orderId: string; fileId: string }> }) {
  const agent = await getAuthenticatedAgent(request);
  if (!agent) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const { orderId, fileId } = await params;
  const file = await prisma.file.findFirst({
    where: { id: fileId, orderId, order: { shopId: agent.shopId, status: 'PRINTING' } },
    select: { cloudinaryUrl: true, convertedPdfUrl: true, status: true, expiresAt: true },
  });
  if (!file) return NextResponse.json({ error: 'Document is not available for this print job.' }, { status: 404 });
  if (file.status === 'EXPIRED' || file.expiresAt.getTime() <= Date.now()) {
    return NextResponse.json({ error: 'The document has expired.' }, { status: 410 });
  }
  try {
    const source = file.convertedPdfUrl || file.cloudinaryUrl || '';
    const r2Path = storedPrintR2Path(source);
    const blobPath = storedPrintBlobPath(source);
    const expiresAt = file.expiresAt.getTime();
    const url = r2Path ? await signPrintR2Get(r2Path, expiresAt) : blobPath ? await signPrintBlobGet(blobPath, expiresAt) : null;
    if (!url) return NextResponse.json({ error: 'Document storage is unavailable.' }, { status: 404 });
    return NextResponse.json({ url }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch {
    return NextResponse.json({ error: 'Could not get a fresh document download.' }, { status: 503 });
  }
}
