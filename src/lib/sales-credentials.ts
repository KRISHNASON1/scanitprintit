import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

function credentialsKey() {
  const key = process.env.SALES_CREDENTIALS_KEY;
  if (!key || !/^[0-9a-f]{64}$/i.test(key)) throw new Error('Sales credential encryption is unavailable.');
  return Buffer.from(key, 'hex');
}

export function generateSalesUsername(name: string) {
  const prefix = name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 24).replace(/^-+|-+$/g, '') || 'sales';
  return prefix + '-' + randomBytes(6).toString('hex');
}

export function generateSalesPassword(id: string, version: string) {
  const password = randomBytes(24).toString('base64url');
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', credentialsKey(), nonce);
  cipher.setAAD(Buffer.from(JSON.stringify([id, version])));
  const encrypted = Buffer.concat([cipher.update(password, 'utf8'), cipher.final()]);
  return { password, encryptedPassword: Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString('base64url') };
}

export function readSalesPassword(envelope: string, id: string, version: string) {
  const stored = Buffer.from(envelope, 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', credentialsKey(), stored.subarray(0, 12));
  decipher.setAAD(Buffer.from(JSON.stringify([id, version])));
  decipher.setAuthTag(stored.subarray(12, 28));
  return Buffer.concat([decipher.update(stored.subarray(28)), decipher.final()]).toString('utf8');
}
