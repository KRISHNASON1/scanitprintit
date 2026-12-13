'use client';

import { useRef, useState, useTransition, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { parsePagePrice } from '@/lib/print-pricing';
import { normalizeReference, paise } from '@/lib/shop-finance';
import { normalizeTrialPhone } from '@/lib/shop-trial';
import AdminLoginDetails, { type ShopCredentials } from './AdminLoginDetails';
import styles from './admin-finance.module.css';

export default function AdminFinanceForm({ shopId, payload, label, children, primary = false, confirmText }: {
  shopId: string; payload: Record<string, string>; label: string; children?: ReactNode; primary?: boolean; confirmText?: string;
}) {
  const router = useRouter();
  const lock = useRef(false);
  const [refreshing, startRefresh] = useTransition();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const [credentials, setCredentials] = useState<ShopCredentials | null>(null);
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (lock.current || refreshing) return;
    const form = event.currentTarget;
    const fields = Object.fromEntries(new FormData(form));
    const amount = parsePagePrice(fields.confirmAmount);
    const confirmAmount = amount === null ? 0 : paise(amount);
    let error = '';
    if ('confirmAmount' in fields && (confirmAmount < 1 || confirmAmount > 2_147_483_647)) {
      error = 'Enter the amount sent with up to two decimal places.';
    } else if ('reference' in fields && !normalizeReference(fields.reference)) {
      error = 'Enter a valid payment reference or UTR.';
    } else if ('phone' in fields && !normalizeTrialPhone(fields.phone)) {
      error = 'Enter a valid Indian mobile number.';
    }
    if (error) {
      setFailed(true);
      setMessage(error);
      return;
    }
    if (confirmText && !window.confirm(confirmText)) return;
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
        body: JSON.stringify({ ...fields, ...payload, ...('confirmAmount' in fields && { confirmAmount }) }),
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
      startRefresh(() => router.refresh());
    } catch (cause) {
      whatsAppTab?.close();
      setFailed(true);
      setMessage(cause instanceof Error ? cause.message : 'Could not save the record.');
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
    <button className={primary ? styles.primary : styles.button} disabled={pending || refreshing}>{pending ? 'Saving…' : refreshing ? 'Updating…' : label}</button>
    {message && <p className={styles.small} role={failed ? 'alert' : 'status'}>{message}</p>}
  </form>;
}
