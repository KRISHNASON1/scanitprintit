import nextWorker from '../.open-next/worker.js';
import { networkOf } from '../src/lib/client-network';

type WorkerContext = {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
};

type WorkerEnv = {
  CRON_SECRET?: string;
  DATABASE_URL?: string;
  ASSETS: { fetch(request: Request): Promise<Response> };
  PUBLIC_REQUESTS?: { limit(options: { key: string }): Promise<{ success: boolean }> };
};

// Files go straight to storage, so every request body the site itself reads is small.
const MAX_BODY_BYTES = 1_000_000;

/** Anything a visitor without an account can send that writes data or starts paid work. */
function isPublicWork(method: string, pathname: string) {
  if (method !== 'GET' && method !== 'HEAD') return pathname.startsWith('/api/') || pathname.startsWith('/sales');
  return pathname === '/api/print-shop' || /^\/s\/[^/]+\/poster\/?$/.test(pathname);
}

/** Stops floods before they reach the database. Password and pairing limits are separate and exact. */
async function isFlooding(request: Request, env: WorkerEnv) {
  const network = networkOf(request.headers.get('cf-connecting-ip'));
  if (!network || !env.PUBLIC_REQUESTS) return false;
  try {
    return !(await env.PUBLIC_REQUESTS.limit({ key: network })).success;
  } catch {
    return false;
  }
}

const worker = {
  async fetch(request: Request, env: WorkerEnv, context: WorkerContext) {
    const url = new URL(request.url);
    if (url.hostname === 'scanitprintit.in' || (url.hostname === 'www.scanitprintit.in' && url.protocol === 'http:')) {
      url.protocol = 'https:';
      url.hostname = 'www.scanitprintit.in';
      return Response.redirect(url, 308);
    }

    if (Number(request.headers.get('content-length')) > MAX_BODY_BYTES) {
      return Response.json({ error: 'This request is too large.' }, { status: 413 });
    }
    if (isPublicWork(request.method, url.pathname) && await isFlooding(request, env)) {
      return Response.json({ error: 'Too many requests from this connection. Wait a minute, then try again.' },
        { status: 429, headers: { 'Retry-After': '60', 'Cache-Control': 'no-store' } });
    }

    if (request.method === 'GET' && url.pathname === '/api/print-shop') {
      const { qrShop } = await import('./qr-shop');
      return qrShop(url.searchParams.get('slug') ?? '', env.DATABASE_URL);
    }

    const isPageRequest = (request.method === 'GET' || request.method === 'HEAD') &&
      !request.headers.has('rsc') && !url.searchParams.has('_rsc');
    if (isPageRequest && /^\/s\/[^/]+\/?$/.test(url.pathname)) {
      const assetUrl = new URL('/qr-entry', url);
      const page = await env.ASSETS.fetch(new Request(assetUrl, { method: request.method }));
      if (page.ok) {
        const response = new Response(page.body, page);
        response.headers.set('X-Robots-Tag', 'noindex, nofollow, nosnippet');
        return response;
      }
    }
    return nextWorker.fetch(request, env, context);
  },

  async scheduled(_controller: unknown, env: WorkerEnv, context: WorkerContext) {
    if (!env.CRON_SECRET) throw new Error('Print cleanup is not configured.');
    const cleanup = new Request('https://www.scanitprintit.in/api/cron/cleanup', {
      headers: { Authorization: 'Bearer ' + env.CRON_SECRET },
    });
    const response = await nextWorker.fetch(cleanup, env, context);
    // Read it to the end: cancelling the short reply made every successful run log an error.
    await response.arrayBuffer();
    if (!response.ok) throw new Error('Scheduled print cleanup failed.');
  },
};

export default worker;
