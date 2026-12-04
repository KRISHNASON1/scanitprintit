import { issueSignedToken, presignUrl } from '@vercel/blob';
import { generateClientTokenFromReadWriteToken } from '@vercel/blob/client';
import { fileExtension } from '@/lib/print-formats';

const blobPrefix = 'blob:print-jobs/';
export const printRetentionMs = 24 * 60 * 60 * 1000;

export function printBlobPath(id: string, filename: string) {
  return `print-jobs/${id}.${fileExtension(filename)}`;
}

export function printBlobReference(pathname: string) {
  return `blob:${pathname}`;
}

export function storedPrintBlobPath(reference: string) {
  if (!reference.startsWith(blobPrefix)) return null;
  const pathname = reference.slice('blob:'.length);
  if (!/^print-jobs\/[a-f0-9-]{36}\.(pdf|docx?|xlsx?|pptx?|png|jpe?g|webp)$/i.test(pathname)) {
    throw new Error('Invalid print storage reference.');
  }
  return pathname;
}

export async function signPrintBlobGet(pathname: string, expiresAt: number) {
  const validUntil = Math.min(Date.now() + 15 * 60_000, expiresAt);
  const token = await issueSignedToken({ pathname, operations: ['get'], validUntil });
  return (await presignUrl(token, { operation: 'get', access: 'private', pathname })).presignedUrl;
}

export function signPrintBlobPut(pathname: string, size: number, contentType: string) {
  return generateClientTokenFromReadWriteToken({
    pathname, maximumSizeInBytes: size, allowedContentTypes: [contentType],
    validUntil: Date.now() + 20 * 60_000,
    addRandomSuffix: false, allowOverwrite: false, ttlDays: 1,
  });
}
