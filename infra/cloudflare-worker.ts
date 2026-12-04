import nextWorker from '../.open-next/worker.js';

type WorkerContext = {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
};

type WorkerEnv = {
  CRON_SECRET?: string;
  DATABASE_URL?: string;
  ASSETS: { fetch(request: Request): Promise<Response> };
};

const worker = {
  async fetch(request: Request, env: WorkerEnv, context: WorkerContext) {
    const url = new URL(request.url);
    if (url.hostname === 'scanitprintit.in') {
      url.hostname = 'www.scanitprintit.in';
      return Response.redirect(url, 308);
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
    await response.body?.cancel();
    if (!response.ok) throw new Error('Scheduled print cleanup failed.');
  },
};

export default worker;
