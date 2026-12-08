'use client';

import { useEffect, useState } from 'react';

type CashfreeFactory = (config: { mode: string }) => {
  checkout: (opts: { paymentSessionId: string; redirectTarget: '_self' }) => Promise<{ error?: { message?: string } } | undefined>;
};

const page: React.CSSProperties = {
  minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 24,
  fontFamily: 'system-ui, -apple-system, "Segoe UI", sans-serif', background: '#f7f5f0', color: '#1d1b16', textAlign: 'center',
};

function loadCashfree() {
  return new Promise<CashfreeFactory>((resolve, reject) => {
    const existing = (window as unknown as { Cashfree?: CashfreeFactory }).Cashfree;
    if (existing) return resolve(existing);
    const script = document.createElement('script');
    const timer = window.setTimeout(() => reject(new Error('timeout')), 15_000);
    script.src = 'https://sdk.cashfree.com/js/v3/cashfree.js';
    script.async = true;
    script.onload = () => {
      window.clearTimeout(timer);
      const loaded = (window as unknown as { Cashfree?: CashfreeFactory }).Cashfree;
      if (loaded) resolve(loaded);
      else reject(new Error('missing'));
    };
    script.onerror = () => { window.clearTimeout(timer); reject(new Error('blocked')); };
    document.head.appendChild(script);
  });
}

export default function PlanCheckout() {
  const [error, setError] = useState('');

  useEffect(() => {
    const params = new URLSearchParams(window.location.hash.slice(1));
    const session = params.get('session');
    const mode = params.get('env') === 'PRODUCTION' ? 'production' : 'sandbox';
    if (!session) {
      queueMicrotask(() => setError('This payment link is incomplete. Close this window and choose your plan again.'));
      return;
    }
    loadCashfree()
      .then(Cashfree => Cashfree({ mode }).checkout({ paymentSessionId: session, redirectTarget: '_self' }))
      .then(result => { if (result?.error) setError(result.error.message || 'The payment could not start. Close this window and try again.'); })
      .catch(() => setError('The payment page could not load. Check your internet connection, then close this window and try again.'));
  }, []);

  return <main style={page}>
    <div>
      <h1 style={{ fontSize: 22, margin: '0 0 8px' }}>{error ? 'Payment did not open' : 'Opening secure payment…'}</h1>
      <p style={{ margin: 0, color: '#5c574c' }}>{error || 'Cashfree will ask how you want to pay.'}</p>
    </div>
  </main>;
}
