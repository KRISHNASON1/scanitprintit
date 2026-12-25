import { isIP } from 'node:net';

/**
 * The network an address belongs to, used to count requests. One IPv6 connection owns a whole /64 and
 * can use a new address for every request, so a /64 counts as one caller. IPv4 addresses stay as they are.
 */
export function networkOf(address: string | null | undefined) {
  if (!address || !isIP(address)) return null;
  const ipv4 = /(?:\d{1,3}\.){3}\d{1,3}$/.exec(address);
  if (ipv4) return ipv4[0];
  const [head, tail] = address.split('::').map(part => part ? part.split(':') : []);
  const groups = tail ? [...head, ...Array<string>(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail] : head;
  return groups.slice(0, 4).map(group => parseInt(group, 16).toString(16)).join(':') + '::/64';
}

/** The caller's network as reported by the hosting platform, or null when it is unknown. */
export function clientNetwork(headers: Headers) {
  if (process.env.PRINT_WEB_HOST === 'cloudflare') return networkOf(headers.get('cf-connecting-ip'));
  if (process.env.VERCEL === '1') return networkOf(headers.get('x-vercel-forwarded-for')?.split(',')[0]?.trim());
  return '127.0.0.1';
}
