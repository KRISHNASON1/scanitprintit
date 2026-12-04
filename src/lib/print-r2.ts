import { AwsClient } from 'aws4fetch';

const referencePrefix = 'r2:';
const printKeyPattern = /^print-jobs\/[a-f0-9-]{36}\.(pdf|docx?|xlsx?|pptx?|png|jpe?g|webp)$/i;

export function storedPrintR2Path(reference: string) {
  if (!reference.startsWith(referencePrefix)) return null;
  const pathname = reference.slice(referencePrefix.length);
  if (!printKeyPattern.test(pathname)) throw new Error('Invalid R2 print storage reference.');
  return pathname;
}

export function printR2Reference(pathname: string) {
  return referencePrefix + pathname;
}

async function signedR2Url(pathname: string, method: 'GET' | 'PUT' | 'HEAD' | 'DELETE', seconds: number, headers?: HeadersInit) {
  const { PRINT_R2_ACCOUNT_ID: accountId, PRINT_R2_BUCKET: bucket, PRINT_R2_ACCESS_KEY_ID: accessKeyId,
    PRINT_R2_SECRET_ACCESS_KEY: secretAccessKey } = process.env;
  if (!accountId || !/^[a-f0-9]{32}$/i.test(accountId) || !bucket || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket) ||
      !accessKeyId || !secretAccessKey || !printKeyPattern.test(pathname)) {
    throw new Error('Private print storage is not configured.');
  }
  const url = new URL(`https://${accountId}.r2.cloudflarestorage.com/${bucket}/${pathname}`);
  url.searchParams.set('X-Amz-Expires', String(seconds));
  const aws = new AwsClient({ accessKeyId, secretAccessKey, service: 's3', region: 'auto' });
  return (await aws.sign(url, { method, headers, aws: { signQuery: true, allHeaders: true } })).url;
}

export function signPrintR2Get(pathname: string, expiresAt: number) {
  const seconds = Math.min(15 * 60, Math.floor((expiresAt - Date.now()) / 1000));
  if (seconds < 1) throw new Error('Print file expired.');
  return signedR2Url(pathname, 'GET', seconds);
}

export function signPrintR2Put(pathname: string, contentType: string, bytes?: number) {
  const headers: Record<string, string> = { 'Content-Type': contentType, 'If-None-Match': '*' };
  if (bytes !== undefined) headers['Content-Length'] = String(bytes);
  return signedR2Url(pathname, 'PUT', 20 * 60, headers);
}

export async function headPrintR2(pathname: string) {
  const response = await fetch(await signedR2Url(pathname, 'HEAD', 60), {
    method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(10_000),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error('Could not inspect the private print file.');
  const size = Number(response.headers.get('content-length'));
  const uploadedAt = new Date(response.headers.get('last-modified') || '');
  if (!Number.isSafeInteger(size) || size < 1 || !Number.isFinite(+uploadedAt)) {
    throw new Error('Private print storage returned incomplete metadata.');
  }
  return { size, uploadedAt };
}

export async function deletePrintR2(pathname: string) {
  const response = await fetch(await signedR2Url(pathname, 'DELETE', 60), {
    method: 'DELETE', cache: 'no-store', signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok && response.status !== 404) throw new Error('Could not delete the private print file.');
}
