import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { BlobNotFoundError, del, head, put } from '@vercel/blob';
import { prisma } from '@/lib/prisma';
import { fileExtension, officeFileExtension, validatePrintFile } from '@/lib/print-formats';
import { printBlobPath, printBlobReference, printRetentionMs, signPrintBlobGet, signPrintBlobPut } from '@/lib/print-blob';
import { readPrintUpload, signPrintUpload, type PrintUploadTicket } from '@/lib/print-upload-ticket';
import { prepareLargePrint, PrintPreparationError } from '@/lib/prepare-large-print';
import { deletePrintR2, headPrintR2, printR2Reference, signPrintR2Get, signPrintR2Put } from '@/lib/print-r2';
import { prepareR2Print, R2PrintPreparationError } from '@/lib/prepare-r2-print';
import { shopAcceptsOrders, shopOrderAccessSelect, shopOrderClosedMessage } from '@/lib/shop-trial';

export const maxDuration = 180;

const failure = (error: string, status: number) => NextResponse.json({ error }, { status });

const contentTypes: Record<string, string> = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };

export async function POST(request: Request) {
  try {
    const body = await request.json();
    if (body?.action === 'begin') {
      const { shopId, name, bytes } = body;
      if (typeof shopId !== 'string' || typeof name !== 'string' || name.length > 255 || typeof bytes !== 'number') {
        return failure('Choose a file to upload.', 400);
      }
      const invalid = validatePrintFile({ name, size: bytes });
      if (invalid) return failure(invalid, 400);
      const shop = await prisma.shop.findUnique({ where: { id: shopId }, select: shopOrderAccessSelect });
      if (!shopAcceptsOrders(shop)) return failure(shopOrderClosedMessage, 409);
      const id = randomUUID();
      const contentType = contentTypes[fileExtension(name)] ?? 'application/octet-stream';
      const pathname = printBlobPath(id, name);
      if (process.env.PRINT_STORAGE === 'r2') {
        const uploadUrl = await signPrintR2Put(pathname, contentType, bytes);
        const ticket = await signPrintUpload('upload', { id, shopId, name, bytes, storage: 'r2' });
        return NextResponse.json({ uploadUrl, contentType, ticket });
      }
      const uploadToken = await signPrintBlobPut(pathname, bytes, contentType);
      const ticket = await signPrintUpload('upload', { id, shopId, name, bytes });
      return NextResponse.json({ pathname, uploadToken, contentType, ticket });
    }

    if (body?.action !== 'finish') return failure('Choose a file to upload.', 400);
    const ticket = await readPrintUpload<PrintUploadTicket>('upload', body.ticket);
    if (!ticket) return failure('This upload expired. Please try again.', 422);
    const shop = await prisma.shop.findUnique({ where: { id: ticket.shopId }, select: shopOrderAccessSelect });
    if (!shopAcceptsOrders(shop)) return failure(shopOrderClosedMessage, 409);
    const pathname = printBlobPath(ticket.id, ticket.name);
    const officeExtension = officeFileExtension(ticket.name);
    if (ticket.storage === 'r2') {
      const object = await headPrintR2(pathname);
      if (!object) return failure('The file has not finished uploading. Please try again.', 422);
      if (object.size !== ticket.bytes) return failure('The upload was incomplete. Please try again.', 422);
      const expiresAt = object.uploadedAt.getTime() + printRetentionMs;
      const source = await signPrintR2Get(pathname, expiresAt);
      const printPath = officeExtension ? printBlobPath(randomUUID(), 'document.pdf') : pathname;
      try {
        const upload = officeExtension ? await signPrintR2Put(printPath, 'application/pdf') : undefined;
        const { pages, size } = await prepareR2Print({
          source, upload, extension: fileExtension(ticket.name), size: ticket.bytes, signal: request.signal,
        });
        if (officeExtension && (await headPrintR2(printPath))?.size !== size) {
          throw new Error('The converted document was not saved.');
        }
        const receipt = await signPrintUpload('ready', {
          id: ticket.id, shopId: ticket.shopId, originalName: ticket.name,
          storage: printR2Reference(printPath), pages, expiresAt,
        });
        if (officeExtension) await deletePrintR2(pathname).catch(() => {});
        return NextResponse.json({ receipt, pages });
      } catch (error) {
        if (officeExtension) await deletePrintR2(printPath).catch(() => {});
        throw error;
      }
    }
    const blob = await head(pathname);
    if (blob.size !== ticket.bytes) return failure('The upload was incomplete. Please try again.', 422);

    const expiresAt = blob.uploadedAt.getTime() + printRetentionMs;
    const source = await signPrintBlobGet(pathname, expiresAt);
    let printPath = pathname;
    const pages = await prepareLargePrint({
      source, extension: fileExtension(ticket.name), officeExtension, size: ticket.bytes,
      signal: request.signal,
      storePdf: async (stream, signal) => {
        printPath = printBlobPath(randomUUID(), 'document.pdf');
        await put(printPath, stream, {
          access: 'private', contentType: 'application/pdf', addRandomSuffix: false,
          allowOverwrite: false, ttlDays: 1, multipart: true, abortSignal: signal,
        });
      },
    });
    if (officeExtension) await del(pathname).catch(() => {});
    const receipt = await signPrintUpload('ready', {
      id: ticket.id, shopId: ticket.shopId, originalName: ticket.name,
      storage: printBlobReference(printPath), pages, expiresAt,
    });
    return NextResponse.json({ receipt, pages });
  } catch (error) {
    if (error instanceof PrintPreparationError || error instanceof R2PrintPreparationError) return failure(error.message, 422);
    if (error instanceof BlobNotFoundError) return failure('The file has not finished uploading. Please try again.', 422);
    console.error('Large print upload failed', { errorType: error instanceof Error ? error.name : undefined });
    return failure('The file could not be prepared. Please try again.', 503);
  }
}
