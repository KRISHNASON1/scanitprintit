'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { DOWNLOAD_URL, SUPPORT_WHATSAPP_URL } from '@/lib/marketing';
import styles from './marketing.module.css';

const plans = [
  { name: 'Monthly', price: '₹300', period: 'per month', note: 'Start one month at a time.', features: ['Unlimited print jobs', '1 printer / 1 Windows PC', 'QR ordering & owner dashboard', 'Email support'] },
  { name: 'Annual', price: '₹2,000', period: 'paid once per year', note: 'Save ₹1,600 compared with 12 monthly payments.', features: ['Everything in Monthly', 'Priority support', 'Dedicated setup call', 'About ₹167 per month'], featured: true },
  { name: 'Lifetime', price: '₹5,000', period: 'one-time software payment', note: 'For shops choosing long-term access.', features: ['Everything in Annual', 'Lifetime software updates', 'VIP onboarding call', 'No recurring software subscription'] },
];

export default function PricingCards() {
  const [selectedPlan, setSelectedPlan] = useState<(typeof plans)[number] | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const dialogId = useId();
  const titleId = `${dialogId}-title`;

  useEffect(() => {
    const popup = dialog.current;
    if (selectedPlan && popup && !popup.open) popup.showModal();
  }, [selectedPlan]);

  return <>
    <div className={styles.pricingGrid}>
      {plans.map(plan => <article key={plan.name} className={`${styles.priceCard} ${plan.featured ? styles.featured : ''}`}>
        <p className={styles.eyebrow}>{plan.name}</p><p className={styles.price}>{plan.price}</p><p>{plan.period}</p><p className={styles.planNote}>{plan.note}</p>
        <ul className={styles.checklist}>{plan.features.map(feature => <li key={feature}>{feature}</li>)}</ul>
        <button type="button" className={`${styles.planButton} ${plan.featured ? styles.buttonLight : styles.buttonSecondary}`}
          aria-haspopup="dialog" aria-controls={dialogId} onClick={() => setSelectedPlan(plan)}>
          Choose {plan.name}
        </button>
      </article>)}
    </div>
    <p className={styles.smallPrint}>No GST charged. Software subscription only. Paper, ink, hardware, internet and payment-provider charges are separate. Confirm the final invoice and cancellation terms before activation.</p>

    <dialog ref={dialog} id={dialogId} className={styles.planDialog} aria-labelledby={titleId} onClose={() => setSelectedPlan(null)}>
      <div className={styles.planDialogHeader}>
        <h2 id={titleId}>Get started</h2>
        <form method="dialog">
          <button type="submit" className={styles.planDialogClose} aria-label="Close setup guide">×</button>
        </form>
      </div>
      {selectedPlan && <>
        <p className={styles.selectedPlan}>{selectedPlan.name} plan · {selectedPlan.price} {selectedPlan.period}</p>
        <ol className={styles.planGuide}>
          <li>Install ScanItPrintIt from the Microsoft Store on your shop’s Windows PC.</li>
          <li>Open the app and choose <strong>Start free trial</strong>. Enter your shop name and mobile number. A UPI ID or bank account for future payouts is optional. The trial runs for 24 hours with unlimited prints.</li>
          <li>Select your printer, scan your shop QR, and upload a file to print for free.</li>
        </ol>
        <p className={styles.planHelp}>Already have a shop? Sign in in the app with your Shop ID and password, or use a pairing code.</p>
        <div className={styles.planDialogActions}>
          <a className={styles.button} href={DOWNLOAD_URL}>Get it from Microsoft Store <span aria-hidden="true">↗</span></a>
          <a className={styles.textLink} target="_blank" rel="noreferrer" href={`${SUPPORT_WHATSAPP_URL}?text=${encodeURIComponent(`Hi, I am interested in the ${selectedPlan.name} plan (${selectedPlan.price}, ${selectedPlan.period}) for ScanItPrintIt. Please help me activate this plan for my shop.`)}`}>
            Activate {selectedPlan.name} on WhatsApp
          </a>
        </div>
      </>}
    </dialog>
  </>;
}
