'use client';

import { useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { paise } from '@/lib/shop-finance';
import AdminLoginDetails, { type ShopCredentials } from './AdminLoginDetails';
import styles from './admin-finance.module.css';

export default function AdminFinanceForm({ shopId, payload, label, children, primary = false, confirmText }: {
  shopId: string; payload: Record<string, string>; label: string; children?: ReactNode; primary?: boolean; confirmText?: string;
}) {
  const router = useRouter();
  const lock = useRef(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const [credentials, setCredentials] = useState<ShopCredentials | null>(null);
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (lock.current || (confirmText && !window.confirm(confirmText))) return;
    const form = event.currentTarget;
    const fields = Object.fromEntries(new FormData(form));
    const notify = payload.action === 'recordPayoutAndNotify';
    // Reserve the tab during the submit gesture, before the request resolves.
    const whatsAppTab = notify ? window.open('', '_blank') : null;
    if (whatsAppTab) whatsAppTab.opener = null;
    lock.current = true;
    setPending(true);
    setMessage('');
    try {
      const response = await fetch(`/api/admin/shops/${shopId}/finance`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...fields, ...payload, ...(fields.confirmAmount ? { confirmAmount: paise(Number(fields.confirmAmount)) } : {}) }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      setFailed(false);
      setMessage(result.message);
      if (result.credentials) {
        setCredentials(result.credentials);
        return;
      }
      if (notify) {
        if (whatsAppTab && !whatsAppTab.closed) {
          whatsAppTab.location.replace(result.whatsAppHref);
          window.location.assign(result.paidHref);
        } else {
          window.location.assign(result.whatsAppHref);
        }
        return;
      }
      if (payload.action === 'recordSubscription' || payload.action === 'recordPayout') form.reset();
      router.refresh();
    } catch (error) {
      whatsAppTab?.close();
      setFailed(true);
      setMessage(error instanceof Error ? error.message : 'Could not save the record.');
    } finally {
      lock.current = false;
      setPending(false);
    }
  }
  if (credentials) return <div className={styles.stack}>
    <p role="status">{message}</p>
    <AdminLoginDetails credentials={credentials} />
    <Link className={styles.link} href="/admin?view=shops" prefetch={false}>Open Shops &amp; activity</Link>
  </div>;
  return <form onSubmit={submit} className={styles.formActions}>
    {children}
    <button className={primary ? styles.primary : styles.button} disabled={pending}>{pending ? 'Saving…' : label}</button>
    {message && <p className={styles.small} role={failed ? 'alert' : 'status'}>{message}</p>}
  </form>;
}
