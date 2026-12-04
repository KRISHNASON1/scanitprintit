'use client';

import { useEffect, useState } from 'react';
import type { ShopPrintInfo } from '@/lib/shop-print-info';
import { CustomerPrintFrame } from './CustomerPrintFrame';
import ShopUploadUI from './ShopUploadUI';
import styles from './customer-print.module.css';

type Lookup =
  | { state: 'loading' | 'missing' | 'error' }
  | { state: 'ready'; shop: ShopPrintInfo };

export default function QrEntryUI() {
  const [lookup, setLookup] = useState<Lookup>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    let mounted = true;

    async function load() {
      try {
        const path = /^\/s\/([^/]+)\/?$/.exec(window.location.pathname);
        if (!path) return { state: 'missing' } as const;
        const params = new URLSearchParams({ slug: decodeURIComponent(path[1]) });
        const response = await fetch(`/api/print-shop?${params}`, { cache: 'no-store', signal: controller.signal });
        if (response.status === 404) return { state: 'missing' } as const;
        if (!response.ok) return { state: 'error' } as const;
        return { state: 'ready', shop: await response.json() as ShopPrintInfo } as const;
      } catch {
        return { state: 'error' } as const;
      }
    }

    void load().then(result => {
      clearTimeout(timer);
      if (mounted) setLookup(result);
    });
    return () => {
      mounted = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [attempt]);

  if (lookup.state === 'ready') return <ShopUploadUI shop={lookup.shop} />;

  return (
    <CustomerPrintFrame shop="Print at this shop" stage={1}>
      <section className={styles.card} aria-live="polite">
        {lookup.state === 'loading' && <p role="status">Loading the shop’s print options…</p>}
        {lookup.state === 'missing' && <p>Shop link unavailable. Please scan the shop’s current QR code.</p>}
        {lookup.state === 'error' && <>
          <p>We couldn’t load this shop’s print options.</p>
          <button className={styles.chooseButton} type="button" onClick={() => {
            setLookup({ state: 'loading' });
            setAttempt(value => value + 1);
          }}>Try again</button>
        </>}
        <noscript><p>Enable JavaScript to upload files and place a print order.</p></noscript>
      </section>
    </CustomerPrintFrame>
  );
}
