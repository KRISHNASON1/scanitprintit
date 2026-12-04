import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

type TrialPayout =
  | { method: 'upi'; upiId: string }
  | { method: 'bank'; accountHolder: string; accountNumber: string; ifsc: string };

export function parseTrialPayout(value: unknown): TrialPayout | null {
  if (typeof value !== 'object' || value === null) return null;
  const payout = value as Record<string, unknown>;
  if (payout.method === 'upi' && typeof payout.upiId === 'string') {
    const upiId = payout.upiId.trim();
    return upiId.length <= 100 && /^[\w.-]+@[a-z0-9][a-z0-9.-]*$/i.test(upiId) ? { method: 'upi', upiId } : null;
  }
  if (payout.method !== 'bank' || typeof payout.accountHolder !== 'string' ||
      typeof payout.accountNumber !== 'string' || typeof payout.ifsc !== 'string') return null;
  const accountHolder = payout.accountHolder.trim();
  const accountNumber = payout.accountNumber.trim();
  const ifsc = payout.ifsc.trim().toUpperCase();
  if (accountHolder.length < 2 || accountHolder.length > 100 || /[\p{Cc}\p{Cf}]/u.test(accountHolder) ||
      !/^\d{6,20}$/.test(accountNumber) || !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc)) return null;
  return { method: 'bank', accountHolder, accountNumber, ifsc };
}

function encryptionKey() {
  const key = process.env.TRIAL_PAYOUT_KEY;
  if (!key || !/^[0-9a-f]{64}$/i.test(key)) throw new Error('Trial payout encryption is unavailable.');
  return Buffer.from(key, 'hex');
}

export function encryptTrialPayout(payout: TrialPayout, activationHash: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), nonce);
  cipher.setAAD(Buffer.from(activationHash));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(payout), 'utf8'), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString('base64url');
}

export function decryptTrialPayout(value: string, activationHash: string) {
  try {
    const stored = Buffer.from(value, 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), stored.subarray(0, 12));
    decipher.setAAD(Buffer.from(activationHash));
    decipher.setAuthTag(stored.subarray(12, 28));
    const decrypted = Buffer.concat([decipher.update(stored.subarray(28)), decipher.final()]);
    return parseTrialPayout(JSON.parse(decrypted.toString('utf8')));
  } catch {
    return null;
  }
}
