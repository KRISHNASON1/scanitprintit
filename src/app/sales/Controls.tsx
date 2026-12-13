'use client';

import Link from 'next/link';
import { useActionState, useEffect, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { RefreshCw } from 'lucide-react';
import { saveSalesProfile, signInSales } from './actions';
import styles from '@/components/admin-finance.module.css';

export function SalesSignIn() {
  const [error, submit, pending] = useActionState(signInSales, '');
  return <section className={styles.salesLogin}>
    <h1>Sales team sign in</h1>
    <p className={styles.muted}>Use the login provided by your admin to view your shops and commission.</p>
    <form className={styles.stack} action={submit}>
      <label>Sales username<input name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={40} required /></label>
      <label>Password<input type="password" name="password" autoComplete="current-password" required /></label>
      {error && <p role="alert">{error}</p>}
      <button className={styles.primary} disabled={pending}>{pending ? 'Signing in…' : 'Sign in'}</button>
    </form>
    <Link className={styles.link} href="/login">Shop owner or admin sign in</Link>
  </section>;
}

export function SalesRefresh() {
  const router = useRouter();
  const [pending, start] = useTransition();
  useEffect(() => {
    const refresh = () => { if (!document.hidden) router.refresh(); };
    const timer = window.setInterval(refresh, 30000);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('pageshow', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('pageshow', refresh);
    };
  }, [router]);
  return <button className={styles.button} onClick={() => start(() => router.refresh())} disabled={pending}>
    <RefreshCw size={15} aria-hidden="true" />{pending ? 'Refreshing…' : 'Refresh'}
  </button>;
}

export function SalesProfile({ name, phone, username }: { name: string; phone: string | null; username: string }) {
  const [editing, setEditing] = useState(!name || !phone);
  const [draftName, setName] = useState(name);
  const [draftPhone, setPhone] = useState(phone ?? '');
  const [result, submit, pending] = useActionState(async (previous: { error?: string; message?: string }, data: FormData) => {
    const saved = await saveSalesProfile(previous, data);
    if (saved.message) setEditing(false);
    return saved;
  }, {});
  return <section className={styles.panel} aria-label="My profile">
    <div className={styles.panelHeading}>
      <div>
        <h2>{name && phone ? 'My profile' : 'Complete your profile'}</h2>
        <p className={styles.muted}>@{username}{phone && ' · ' + phone}</p>
      </div>
      {!editing && <>
        {result.message && <span role="status">{result.message}</span>}
        <button type="button" className={styles.button} onClick={() => {
          setName(name); setPhone(phone ?? ''); setEditing(true);
        }}>Edit profile</button>
      </>}
    </div>
    {editing && <form className={styles.formBody + ' ' + styles.formActions} action={submit}>
      <input type="hidden" name="username" value={username} />
      <label>Full name<input name="name" autoComplete="name" maxLength={120} value={draftName} onChange={e => setName(e.target.value)} required /></label>
      <label>Mobile number<input type="tel" name="phone" autoComplete="tel" maxLength={28} value={draftPhone} onChange={e => setPhone(e.target.value)} placeholder="Indian mobile number" required /></label>
      <button className={styles.primary} disabled={pending}>{pending ? 'Saving…' : 'Save profile'}</button>
      {name && phone && <button type="button" className={styles.button} disabled={pending} onClick={() => setEditing(false)}>Cancel</button>}
      {result.error && <p role="alert">{result.error}</p>}
    </form>}
  </section>;
}
