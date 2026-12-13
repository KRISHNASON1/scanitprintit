'use client';

import { useActionState, type ReactNode } from 'react';
import { saveSalesmen } from '@/app/admin/salesmen-actions';
import styles from './admin-finance.module.css';

export default function AdminSalesmenForm({ action, label, children }: {
  action: 'commission' | 'record';
  label: string;
  children: ReactNode;
}) {
  const [state, submit, pending] = useActionState(saveSalesmen, {});
  return <form action={submit} className={styles.formActions}>
    <input type="hidden" name="action" value={action} />
    {children}
    <button className={styles.button} disabled={pending}>{pending ? 'Saving…' : label}</button>
    {state.error && <p role="alert">{state.error}</p>}
    {state.message && <p role="status">{state.message}</p>}
  </form>;
}
