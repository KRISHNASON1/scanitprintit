'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Plus } from 'lucide-react';
import { money, SHOP_PLANS } from '@/lib/shop-finance';
import styles from './admin-finance.module.css';

export default function CreateAdminShop({ today }: { today: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [plan, setPlan] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  async function create(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setMessage('');
    try {
      const response = await fetch('/api/admin/shops', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.fromEntries(new FormData(event.currentTarget))),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      router.push(`/admin/shops/${result.shop.id}/finance`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not create the shop.');
    } finally {
      setSaving(false);
    }
  }
  return <div>
    {!open ? <button type="button" onClick={() => setOpen(true)} className={styles.primary}><Plus size={15} /> New shop</button> :
      <section className={styles.panel}>
        <div className={styles.panelHeading}><h2>Onboard a shop</h2><button type="button" className={styles.button} onClick={() => setOpen(false)}>Close</button></div>
        <form onSubmit={create} className={`${styles.formActions} ${styles.formBody}`}>
          <label>Shop name<input name="name" required maxLength={120} /></label>
          <label>Owner username<input name="ownerUsername" required autoComplete="off" maxLength={100} /></label>
          <label>Owner password<input name="ownerPassword" type="password" required autoComplete="new-password" minLength={8} maxLength={72} /></label>
          <label>Plan<select name="plan" value={plan} onChange={e => setPlan(e.target.value)}>
            <option value="">Assign later</option>
            {Object.entries(SHOP_PLANS).map(([key, value]) => <option value={key} key={key}>{value.label} · {money(value.amountPaise)}</option>)}
          </select></label>
          {plan && <label>First payment due<input type="date" name="firstDue" defaultValue={today} required /></label>}
          <button className={styles.primary} disabled={saving}>{saving ? 'Creating…' : 'Create shop'}</button>
          {message && <p role="alert">{message}</p>}
        </form>
      </section>}
  </div>;
}
