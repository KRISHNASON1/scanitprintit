import Link from 'next/link';
import type { decryptTrialPayout } from '@/lib/trial-payout';
import AdminFinanceForm from './AdminFinanceForm';
import { formatIndiaDay, formatIndiaTime, Badge } from './AdminFinanceShared';
import { indiaDay, money } from '@/lib/shop-finance';
import { payoutWhatsAppHref } from '@/lib/payout-receipt';
import styles from './admin-finance.module.css';

export type PayoutSummary = {
  id: string;
  status: 'PREPARED' | 'PAID' | 'VOID';
  throughDate: Date;
  createdAt: Date;
  transferredAt: Date | null;
  amountPaise: number;
  transferReference: string | null;
  _count: { items: number };
};

// Render only in the authenticated register. No separate client fetch or local storage.
export function PayoutAccount({ account }: { account: NonNullable<ReturnType<typeof decryptTrialPayout>> }) {
  return <div className={styles.account}>
    {account.method === 'upi' ? <>
      <small>UPI ID</small>
      <strong>{account.upiId}</strong>
    </> : <>
      <strong>{account.accountHolder}</strong>
      <span>A/c <bdi>{account.accountNumber}</bdi></span>
      <span>IFSC <bdi>{account.ifsc}</bdi></span>
    </>}
  </div>;
}

export function MarkPayoutPaid({ shopId, payout, today, shopName }: {
  shopId: string; payout: Pick<PayoutSummary, 'id' | 'throughDate' | 'amountPaise'>; today: string; shopName?: string;
}) {
  return <AdminFinanceForm shopId={shopId} payload={{ action: 'recordPayout', payoutId: payout.id }}
    label={`Done · Clear payout ${money(payout.amountPaise)}`} primary confirmText={`Record ${money(payout.amountPaise)} as already sent to ${shopName ?? 'this shop'}? This closes the payout permanently. No money will be sent by this button.`}>
    <label>Amount sent (₹)<input name="confirmAmount" type="number" min="0.01" max="21474836.47" step="0.01" required /></label>
    <label>Transfer reference / UTR<input name="reference" required minLength={3} maxLength={120} autoComplete="off" /></label>
    <label>Transfer date (IST)<input name="date" type="date" max={today} min={indiaDay(payout.throughDate)} defaultValue={today} required /></label>
  </AdminFinanceForm>;
}

export function PayoutRegisterAction({ shopId, shopName, prepared, available, valid, day, today }: {
  shopId: string; shopName: string; prepared?: PayoutSummary; available: number; valid: boolean; day: string; today: string;
}) {
  if (!prepared) return <div className={styles.payoutAction}>
    {available > 0 ? <>
      <AdminFinanceForm shopId={shopId} payload={{ action: 'preparePayout', day, scope: 'balance', expectedPaise: String(available) }}
        label={`Clear payout · ${money(available)}`} primary />
      <small>Review before transferring</small>
    </> : <button className={styles.button} type="button" disabled>Clear payout · {money(0)}</button>}
  </div>;
  if (!valid) return <Badge tone="warn">{indiaDay(prepared.throughDate) > day ? 'Later payout open' : 'On hold · check orders'}</Badge>;
  return <div className={styles.payoutAction}>
    <small>{prepared._count.items} orders · through {formatIndiaDay(prepared.throughDate)}</small>
    <small>Check for an existing transfer first.</small>
    <small>Reviewed {formatIndiaTime(prepared.createdAt)} IST</small>
    {available > 0 && <small>{money(available)} stays due for later.</small>}
    <details key={prepared.id} open>
      <summary className={styles.button}>Locked · {money(prepared.amountPaise)}</summary>
      <p className={styles.small}>Verify the recipient and bank transfer before recording {money(prepared.amountPaise)} for {shopName}.</p>
      <MarkPayoutPaid shopName={shopName} shopId={shopId} payout={prepared} today={today} />
    </details>
    {available > 0 && <AdminFinanceForm shopId={shopId} payload={{
      action: 'preparePayout', day, scope: 'balance', replacePayoutId: prepared.id,
      expectedPaise: String(prepared.amountPaise + available),
    }} label={`Combine unpaid · ${money(prepared.amountPaise + available)}`}
      confirmText={`Only combine if you have NOT transferred ${money(prepared.amountPaise)} to ${shopName}. Cancel that unpaid batch and review the combined balance?`} />}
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
