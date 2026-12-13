'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useRef, useState, type FormEvent } from 'react';
import { adminOwnerPasswordError } from '@/lib/admin-form-validation';
import styles from './admin-finance.module.css';
import AdminLoginDetails, { type ShopCredentials } from './AdminLoginDetails';

export default function AdminOwnerLogin({ shopId, username }: { shopId: string; username: string | null }) {
  const router = useRouter();
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [credentials, setCredentials] = useState<ShopCredentials | null>(null);
  const [savedUsername, setSavedUsername] = useState<string | null>(null);
  const [error, setError] = useState('');
  const owner = savedUsername ?? username;

  async function issue(password?: string) {
    if (lock.current || (owner && !window.confirm('Replace the owner password for this shop? The old password will stop working for new sign-ins.'))) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      const response = await fetch(`/api/admin/shops/${shopId}/owner-credentials`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({ action: owner ? 'reset' : 'create', password }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      setSavedUsername(result.username);
      setCredentials({ username: result.username, password: result.password });
      router.refresh();
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not update the owner login.');
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  async function setPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const password = new FormData(form).get('password');
    const problem = adminOwnerPasswordError(password);
    if (typeof password !== 'string' || problem) {
      setError(problem ?? 'Enter an owner password.');
      return;
    }
    if (await issue(password)) form.reset();
  }

  return <section id="owner-login" className={styles.details} aria-labelledby="owner-login-heading">
    <h3 id="owner-login-heading">Shop owner login</h3>
    <p className={styles.muted}>{owner ? <>Username <strong>{owner}</strong></> : 'Generate a username and password for the shop owner.'}</p>
    {credentials ? <div className={styles.stack}>
      <AdminLoginDetails credentials={credentials} />
      <div className={styles.controls}>
        <button type="button" className={styles.button} onClick={() => setCredentials(null)}>Done</button>
        <Link href="/login" className={styles.link} target="_blank" rel="noopener noreferrer">Open shop sign-in</Link>
      </div>
    </div> : <>
      {owner && <p className={styles.small}>To give the owner a new password, reset it below.</p>}
      <button type="button" className={styles.button} disabled={busy} onClick={() => void issue()}>
        {busy ? 'Saving…' : owner ? 'Reset and generate password' : 'Generate owner login'}
      </button>
      {owner && <details>
        <summary>Set your own password</summary>
        <form className={styles.formActions} onSubmit={setPassword}>
          <label>New password<input name="password" type="password" autoComplete="new-password" minLength={8} maxLength={72} required /></label>
          <button className={styles.button} disabled={busy}>Save password</button>
        </form>
      </details>}
    </>}
    {error && <p role="alert" className={styles.small}>{error}</p>}
  </section>;
}
