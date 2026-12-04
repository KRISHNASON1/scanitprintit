import bcrypt from 'bcryptjs';

async function passwordOperation(input: { password: string; hash?: string }) {
  const { PASSWORD_SERVICE_URL, PASSWORD_SERVICE_SECRET } = process.env;
  if (!PASSWORD_SERVICE_URL || !PASSWORD_SERVICE_SECRET) throw new Error('Hosted password verification is not configured.');
  const url = new URL('/password', PASSWORD_SERVICE_URL);
  if (url.protocol !== 'https:') throw new Error('Password verification requires HTTPS.');
  const response = await fetch(url, {
    method: 'POST', redirect: 'manual', cache: 'no-store',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + PASSWORD_SERVICE_SECRET },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error('Hosted password verification is unavailable.');
  return await response.json() as { hash?: string; valid?: boolean };
}

export async function hashPassword(password: string) {
  if (process.env.PRINT_WEB_HOST === 'cloudflare') {
    const { hash } = await passwordOperation({ password });
    if (typeof hash !== 'string' || !/^\$2b\$10\$[./A-Za-z0-9]{53}$/.test(hash)) {
      throw new Error('Hosted password hashing returned an invalid result.');
    }
    return hash;
  }
  return await bcrypt.hash(password, 10);
}

export async function verifyPassword(password: string, hash: string) {
  if (process.env.PRINT_WEB_HOST === 'cloudflare') {
    return (await passwordOperation({ password, hash })).valid === true;
  }
  return await bcrypt.compare(password, hash);
}
