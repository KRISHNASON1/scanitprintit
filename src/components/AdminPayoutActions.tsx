import Link from 'next/link';
import AdminFinanceForm from './AdminFinanceForm';
import { indiaDay } from '@/lib/shop-finance';
import { normalizeTrialPhone } from '@/lib/shop-trial';
import { payoutWhatsAppHref } from '@/lib/payout-receipt';
import styles from './admin-finance.module.css';

export type PayoutSummary = {
  id: string;
  status: 'PREPARED' | 'PAID' | 'VOID';
  throughDate: Date;
  transferredAt: Date | null;
  amountPaise: number;
  transferReference: string | null;
  _count: { items: number };
};

export function MarkPayoutPaid({ shopId, payout, today, whatsAppPhone }: {
  shopId: string; payout: Pick<PayoutSummary, 'id' | 'throughDate'>; today: string; whatsAppPhone?: string;
}) {
  const payload: Record<string, string> = whatsAppPhone
    ? { action: 'recordPayoutAndNotify', payoutId: payout.id, whatsAppPhone }
    : { action: 'recordPayout', payoutId: payout.id };
  return <AdminFinanceForm shopId={shopId} payload={payload} label={whatsAppPhone ? 'Save & open WhatsApp' : 'Mark as paid'} primary
    confirmText="Confirm the transfer was sent and matches this payout?">
    <label>Actual amount sent (₹)<input name="confirmAmount" type="number" min="0.01" step="0.01" required /></label>
    <label>Transfer reference / UTR<input name="reference" required minLength={3} maxLength={120} /></label>
    <label>Transfer date (IST)<input name="date" type="date" max={today} min={indiaDay(payout.throughDate)} defaultValue={today} required /></label>
  </AdminFinanceForm>;
}

export function PayoutRegisterAction({ shopId, shopName, number, prepared, paid, hasEligibleOrders, phoneHref, today }: {
  shopId: string; shopName: string; number: string | null; prepared: PayoutSummary | undefined;
  paid: PayoutSummary[]; hasEligibleOrders: boolean; phoneHref: string; today: string;
}) {
  const phone = normalizeTrialPhone(number);
  if (prepared && phone) return <details className={styles.payoutAction}>
    <summary className={styles.primary}>Mark as paid &amp; send</summary>
    <MarkPayoutPaid shopId={shopId} payout={prepared} today={today} whatsAppPhone={phone} />
  </details>;

  if (prepared) return <Link className={styles.button} href={phoneHref}>Add WhatsApp number</Link>;
  return <div className={styles.payoutAction}>
    {paid.map(batch => <PayoutWhatsApp key={batch.id} shopName={shopName} number={number} payout={batch} phoneHref={phoneHref} />)}
    {(hasEligibleOrders || paid.length === 0) && <>
      <button type="button" className={styles.button} disabled>Mark as paid &amp; send</button>
      <small>{hasEligibleOrders ? 'Prepare payout first' : 'No payout due'}</small>
    </>}
  </div>;
}

export function PayoutWhatsApp({ shopName, number, payout, phoneHref }: {
  shopName: string; number: string | null; payout: PayoutSummary; phoneHref: string;
}) {
  if (payout.status !== 'PAID' || !payout.transferredAt || !payout.transferReference) return null;
  const href = payoutWhatsAppHref(shopName, number, {
    ...payout, transferredAt: payout.transferredAt, transferReference: payout.transferReference,
    orderCount: payout._count.items,
  });
  if (!href) return <Link className={styles.button} href={phoneHref}>Add WhatsApp number</Link>;
  return <a className={styles.button} href={href}
    target="_blank" rel="noopener noreferrer">Send on WhatsApp</a>;
}
