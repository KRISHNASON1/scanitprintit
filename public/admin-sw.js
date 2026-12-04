self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', event => {
  if (event.request.mode !== 'navigate') return;
  const { origin, pathname } = new URL(event.request.url);
  if (origin !== self.location.origin || (pathname !== '/admin' && !pathname.startsWith('/admin/'))) return;

  // Admin pages contain session-specific finance and shop records.
  event.respondWith(fetch(event.request, { cache: 'no-store' }).catch(() => new Response(
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>ScanItPrintIt Admin</title><body style="font:16px system-ui;margin:12vh auto;padding:0 24px;max-width:460px;background:#f7f5f1;color:#241b16">' +
    '<h1>Admin is offline</h1><p>Reconnect to see current payouts, subscriptions and activity.</p><a href="/admin">Try again</a></body></html>',
    { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } },
  )));
});
