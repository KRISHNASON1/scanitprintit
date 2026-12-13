'use client';

import { useEffect, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { DAY_MS, indiaMidnight } from '@/lib/shop-finance';
import styles from './admin-finance.module.css';

export default function RefreshBalances({ day, today }: { day: string; today: string }) {
  const router = useRouter();
  const [refreshing, start] = useTransition();
  useEffect(() => {
    if (day !== today) return;
    const midnight = +indiaMidnight(today)! + DAY_MS;
    const rollOver = () => {
      if (Date.now() < midnight || document.hidden) return;
      const url = new URL(window.location.href);
      url.searchParams.delete('day');
      if (url.pathname === '/admin') {
        if (url.href === window.location.href) router.refresh();
        else router.replace(url.pathname + url.search, { scroll: false });
      }
    };
    const timer = window.setTimeout(rollOver, Math.max(1000, midnight - Date.now() + 1000));
    // A backgrounded or suspended app can miss the midnight timer.
    document.addEventListener('visibilitychange', rollOver);
    window.addEventListener('pageshow', rollOver);
    window.addEventListener('focus', rollOver);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', rollOver);
      window.removeEventListener('pageshow', rollOver);
      window.removeEventListener('focus', rollOver);
    };
  }, [router, day, today]);
  return <button type="button" className={styles.button} disabled={refreshing} onClick={() => start(() => router.refresh())}>
    {refreshing ? 'Refreshing…' : 'Refresh balances'}
  </button>;
}
