import { money } from './shop-finance';
import { normalizeTrialPhone } from './shop-trial';

const receiptDate = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric',
});

export function payoutWhatsAppHref(shopName: string, number: string | null, payout: {
  throughDate: Date;
  transferredAt: Date;
  amountPaise: number;
  transferReference: string;
  orderCount: number;
}) {
  const phone = normalizeTrialPhone(number);
  if (!phone) return null;
  const text = [
    `Hi ${shopName}, ScanItPrintIt has settled your print payout.`,
    '',
    `Payments through ${receiptDate.format(payout.throughDate)} (IST)`,
    `Transfer date ${receiptDate.format(payout.transferredAt)} (IST)`,
    `Amount ${money(payout.amountPaise)}`,
    `Print orders ${payout.orderCount}`,
    `Transfer reference / UTR ${payout.transferReference}`,
  ].join('\n');
  return `https://wa.me/${phone.slice(1)}?text=${encodeURIComponent(text)}`;
}
