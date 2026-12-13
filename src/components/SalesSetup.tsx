'use client';

import { useActionState, useEffect, useRef, useState, useTransition } from 'react';
import { assignSalesShops, changeSalesLogin, getSalesCredentials } from '@/app/admin/sales-access';
import { DEFAULT_COMMISSION_PAISE } from '@/lib/salesmen';
import { money } from '@/lib/shop-finance';
import styles from './admin-finance.module.css';

type Result = { error?: string; message?: string };
function Feedback({ result }: { result: Result }) {
  return result.error ? <p role="alert">{result.error}</p> : result.message ? <p role="status">{result.message}</p> : null;
}

export function NewSalesLogin() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [opened, setOpened] = useState(false);
  return <>
    <button type="button" className={styles.primary} onClick={() => {
      setOpened(true);
      dialog.current?.showModal();
    }}>Create sales login</button>
    <dialog ref={dialog} className={styles.salesDialog} aria-labelledby="new-sales-login" onClose={() => setOpened(false)}>
      <div className={styles.bar}>
        <h2 id="new-sales-login">Create sales login</h2>
        <button type="button" className={styles.button} onClick={() => dialog.current?.close()}>Close</button>
      </div>
      <p className={styles.muted}>Commission starts at {money(DEFAULT_COMMISSION_PAISE)} per eligible shop.</p>
      {opened && <CreateLoginForm />}
    </dialog>
  </>;
}

type SalesLogin = { username: string; version: string };
type Profile = { id: string; name: string; phone: string | null };

function CredentialControls({ id, version, username }: SalesLogin & { id: string }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [pending, start] = useTransition();
  const request = useRef(0);
  useEffect(() => {
    const invalidate = () => { request.current++; };
    const clear = () => { invalidate(); setPassword(''); };
    const visibility = () => { if (document.hidden) clear(); };
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', clear);
    return () => {
      invalidate();
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', clear);
    };
  }, []);
  useEffect(() => {
    if (!password) return;
    const timer = window.setTimeout(() => setPassword(''), 30000);
    return () => window.clearTimeout(timer);
  }, [password]);

  function retrieve(download: boolean) {
    const current = ++request.current;
    setError('');
    start(async () => {
      try {
        const result = await getSalesCredentials(id, version);
        if (current !== request.current) return;
        if (!result.credentials) { setPassword(''); setError(result.error); return; }
        const credentials = result.credentials;
        if (!download) { setPassword(credentials.password); return; }
        const lines = [
          'ScanItPrintIt sales login', 'Sign in: ' + new URL('/sales', window.location.origin).href,
          'Name: ' + credentials.name, 'Mobile: ' + (credentials.phone || ''),
          'Username: ' + credentials.username, 'Password: ' + credentials.password,
        ];
        const url = URL.createObjectURL(new Blob([lines.join('\r\n') + '\r\n'], { type: 'text/plain;charset=utf-8' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = credentials.username + '-login.txt';
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      } catch {
        if (current === request.current) { setPassword(''); setError('Could not load credentials. Try again.'); }
      }
    });
  }
  return <div className={styles.stack}>
    <div>Username <strong>{username}</strong></div>
    <div>Password <code>{password || '••••••••'}</code></div>
    <div className={styles.formActions}>
      <button type="button" className={styles.button} disabled={pending}
        onClick={() => password ? setPassword('') : retrieve(false)}>{password ? 'Hide password' : 'Show password'}</button>
      <button type="button" className={styles.button} disabled={pending} onClick={() => retrieve(true)}>Download login (.txt)</button>
    </div>
    <small className={styles.muted}>The TXT file contains this salesperson’s password. Share it privately.</small>
    <Feedback result={{ error }} />
  </div>;
}

export function SalesAccess({ id, name, phone, login }: Profile & { login: SalesLogin | null }) {
  const [open, setOpen] = useState(false);
  const [result, submit, pending] = useActionState(changeSalesLogin, {});
  return <details className={styles.details} onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>{login ? 'Manage login · ' + login.username : 'Set up sales login'}</summary>
    {open && (login ? <>
      <CredentialControls key={login.version} id={id} {...login} />
      <form key={login.version} action={submit} className={styles.formActions}>
        <input type="hidden" name="salespersonId" value={id} />
        <input type="hidden" name="version" value={login.version} />
        <label className={styles.salesCheck}><input type="checkbox" name="confirm" value="yes" required />Confirm sign-out of this salesperson’s existing sessions</label>
        <button className={styles.button} name="action" value="reset" disabled={pending}>Generate replacement password</button>
        <button className={styles.button} name="action" value="disable" disabled={pending}>Disable login</button>
      </form>
    </> : <CreateLoginForm person={{ id, name, phone }} />)}
    <Feedback result={result} />
  </details>;
}

function CreateLoginForm({ person }: { person?: Profile }) {
  const [requestId] = useState(() => crypto.randomUUID());
  const [result, submit, pending] = useActionState(changeSalesLogin, {});
  if (result.created) return <>
    <Feedback result={result} />
    <CredentialControls {...result.created} />
  </>;
  return <form className={styles.formActions} action={submit}>
    <input type="hidden" name="action" value={person ? 'setup' : 'newLogin'} />
    <input type="hidden" name={person ? 'salespersonId' : 'requestId'} value={person?.id ?? requestId} />
    <label>Full name<input name="name" defaultValue={person?.name} maxLength={120} autoComplete="off" required /></label>
    <label>Mobile number<input type="tel" name="phone" defaultValue={person?.phone ?? ''} maxLength={28} placeholder="Indian mobile number" autoComplete="off" required /></label>
    <button className={styles.primary} disabled={pending}>{pending ? 'Creating…' : 'Create login'}</button>
    <Feedback result={result} />
  </form>;
}

type Shop = { id: string; name: string; slug: string; shopCode: string; owner: string; paid: boolean };

export function SalesAssignments({ people, shops }: {
  people: { id: string; label: string }[]; shops: Shop[];
}) {
  const [query, search] = useState('');
  const [target, choose] = useState('');
  const [selected, select] = useState<string[]>([]);
  const [result, submit, pending] = useActionState(async (previous: Result, data: FormData) => {
    const next = await assignSalesShops(previous, data);
    if (next.message) { select([]); search(''); }
    return next;
  }, {});
  const names = new Map(people.map(p => [p.id, p.label]));
  const chosen = shops.filter(shop => selected.includes(shop.id));
  const matches = shops.filter(shop => [shop.name, shop.shopCode, shop.slug, shop.id].some(value =>
    value.toLowerCase().includes(query.trim().toLowerCase())));
  const remove = target === 'unassigned';
  const moving = chosen.filter(shop => shop.owner && shop.owner !== target);
  const toggle = (id: string) => select(current => current.includes(id) ? current.filter(value => value !== id) : [...current, id]);

  return <section className={styles.panel}>
    <div className={styles.panelHeading}><h2>Assign shops</h2><span className={styles.muted}>{chosen.length} selected</span></div>
    <form className={styles.formBody} action={submit}>
      <div className={styles.formActions}>
        <label>Salesperson<select required name="salespersonId" value={target} disabled={pending} onChange={e => { choose(e.target.value); select([]); }}>
          <option value="" disabled>Choose a salesperson</option>
          {people.map(person => <option key={person.id} value={person.id}>{person.label}</option>)}
          <option value="unassigned">Remove assignments</option>
        </select></label>
        <label>Search shops<input type="search" value={query} onChange={e => search(e.target.value)} placeholder="Shop name or ID"
          onKeyDown={e => { if (e.key === 'Enter') e.preventDefault(); }} /></label>
      </div>
      <div className={styles.salesList} role="group" aria-label="Shops">
        {matches.map(shop => <label key={shop.id} className={styles.salesCheck}>
          <input type="checkbox" checked={selected.includes(shop.id)} onChange={() => toggle(shop.id)}
            disabled={pending || !target || (remove ? !shop.owner : shop.owner === target)} />
          <span><strong>{shop.name}</strong><small>Shop ID · {shop.shopCode}{shop.shopCode !== shop.slug && ' · /s/' + shop.slug}</small></span>
          <span>{names.get(shop.owner) || 'Unassigned'}{shop.paid && <small>Commission already paid</small>}</span>
        </label>)}
        {!matches.length && <p className={styles.empty}>No matching shops. Try a different name or ID.</p>}
      </div>
      <div className={styles.formActions}>
        {chosen.map(shop => <span key={shop.id}>
          <input type="hidden" name="shopId" value={shop.id} />
          <input type="hidden" name={'previous-' + shop.id} value={shop.owner} />
          <button type="button" className={styles.button} disabled={pending} onClick={() => toggle(shop.id)}>{shop.name} · {shop.shopCode} ×</button>
        </span>)}
      </div>
      {moving.length > 0 && <label className={styles.salesCheck} key={JSON.stringify(moving.map(s => [s.id, s.owner]))}>
        <input name="confirm" type="checkbox" value="yes" required />
        {remove ? 'Remove' : 'Transfer'} {moving.length} existing {moving.length === 1 ? 'assignment' : 'assignments'}. Recorded commissions stay with the original recipient.
      </label>}
      <div className={styles.formActions}>
        <button className={styles.primary} disabled={pending || !target || !chosen.length || chosen.length > 100}>{pending ? 'Applying…' : 'Apply assignments'}</button>
        {chosen.length > 100 ? <p role="alert">Apply up to 100 shops at a time.</p> : <Feedback result={result} />}
      </div>
    </form>
  </section>;
}
