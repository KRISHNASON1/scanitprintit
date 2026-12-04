import { SignJWT, jwtVerify } from 'jose';

const issuer = 'scanitprintit/print-upload';

export type PrintUploadTicket = {
  id: string;
  shopId: string;
  name: string;
  bytes: number;
  storage?: 'r2';
};

export type PreparedPrint = {
  id: string;
  shopId: string;
  originalName: string;
  storage: string;
  pages: number;
  expiresAt: number;
};

function secret() {
  const key = process.env.JWT_SECRET;
  if (!key) throw new Error('Print upload signing is not configured.');
  return new TextEncoder().encode(key);
}

export function signPrintUpload(kind: 'upload' | 'ready', value: PrintUploadTicket | PreparedPrint) {
  return new SignJWT({ value })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(issuer)
    .setAudience(kind)
    .setExpirationTime(kind === 'upload' ? '25m' : '45m')
    .sign(secret());
}

export async function readPrintUpload<T extends PrintUploadTicket | PreparedPrint>(
  kind: 'upload' | 'ready', token: unknown,
): Promise<T | null> {
  if (typeof token !== 'string' || token.length > 5000) return null;
  try {
    const { payload } = await jwtVerify(token, secret(), { algorithms: ['HS256'], issuer, audience: kind });
    return payload.value as T;
  } catch {
    return null;
  }
}
