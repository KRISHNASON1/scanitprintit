import Link from 'next/link';
import { CalendarClock, Menu, Printer, Store, Timer, Wallet } from 'lucide-react';
import type { ReactNode } from 'react';
import { indiaDay } from '@/lib/shop-finance';
import { AdminAppActions } from './AdminApp';
import styles from './admin-finance.module.css';

export const adminSections = {
  payouts: { label: 'Payout', icon: Wallet },
  subscriptions: { label: 'Subscriptions', icon: CalendarClock },
  shops: { label: 'Shops & activity', icon: Store },
  trials: { label: 'Free trials', icon: Timer },
};
export type AdminSection = keyof typeof adminSections;

export function adminSectionHref(section: AdminSection, day?: string) {
  return { pathname: '/admin', query: { view: section, ...(day ? { day } : {}) } };
}

function SectionNav({ section, day }: { section: AdminSection; day?: string }) {
  return <nav className={styles.sectionNav} aria-label="Admin sections">
    {Object.entries(adminSections).map(([key, { label, icon: Icon }]) =>
      <Link key={key} href={adminSectionHref(key as AdminSection, day)}
        aria-current={section === key ? 'page' : undefined}>
        <Icon size={18} aria-hidden="true" /><span>{label}</span>
      </Link>)}
  </nav>;
}

export function AdminFrame({ children, section, day }: { children: ReactNode; section: AdminSection; day?: string }) {
  const brand = <Link href={adminSectionHref('payouts', day)} className={styles.brand}>
    <Printer aria-hidden="true" /><span>ScanItPrintIt<small>Admin</small></span>
  </Link>;
  return <div className={styles.shell}>
    <aside className={styles.sidebar}>
      {brand}
      <SectionNav section={section} day={day} />
      <AdminAppActions />
    </aside>
    <header className={styles.mobileHeader}>
      {brand}
      <details key={section + day} className={styles.mobileMenu}>
        <summary><Menu size={18} aria-hidden="true" /> Sections</summary>
        <div className={styles.mobileMenuBody}><SectionNav section={section} day={day} /><AdminAppActions /></div>
      </details>
    </header>
    <main className={styles.main}>{children}</main>
  </div>;
}

export function Metric({ label, value, detail }: { label: string; value: ReactNode; detail: string }) {
  return <div className={styles.stat}><dt>{label}</dt><dd>{value}</dd><small>{detail}</small></div>;
}

export const formatDay = (day: string) => new Date(day + 'T00:00:00Z').toLocaleDateString('en-IN', {
  timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric',
});
export const formatIndiaDay = (date: Date | null) => date ? formatDay(indiaDay(date)) : '—';
export const formatIndiaTime = (date: Date | null) => date ? date.toLocaleString('en-IN', {
  timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short',
}) : '—';

export function Badge({ children, tone }: { children: ReactNode; tone?: 'ok' | 'warn' }) {
  return <span className={styles.badge} data-tone={tone}>{children}</span>;
}
