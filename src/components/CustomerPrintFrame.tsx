import DocumentLink from './DocumentLink';
import type { ReactNode } from 'react';
import { Check, Printer, Store } from 'lucide-react';
import { Outfit } from 'next/font/google';
import styles from './customer-print.module.css';

const display = Outfit({ subsets: ['latin'], variable: '--print-display', display: 'swap' });
const paidSteps = ['Files & settings', 'Review & pay', 'Collect prints'];
const trialSteps = ['Files & settings', 'Print & collect'];

export const rupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });

export function CustomerPrintFrame({ shop, stage, trialPrint, done, children }: {
  shop: string;
  stage: 1 | 2 | 3;
  trialPrint?: boolean;
  /** The order is finished, so the last step counts as complete too. */
  done?: boolean;
  children: ReactNode;
}) {
  const steps = trialPrint ? trialSteps : paidSteps;
  return (
    <div className={`${styles.screen} ${display.variable}`}>
      <header className={styles.topBar}>
        <div className={styles.topInner}>
          <div className={styles.shopName}><span><Store size={20} aria-hidden="true" /></span>{shop}</div>
          <div className={styles.brand}><Printer size={14} aria-hidden="true" />ScanItPrintIt</div>
        </div>
      </header>
      <main className={styles.wrap}>
        <nav aria-label="Print order progress" className={styles.progressNav} data-stage={stage} data-steps={steps.length} data-done={!!done}>
          <ol>{steps.map((step, i) => {
            const complete = i + 1 < stage || (done && i + 1 === stage);
            return (
              <li key={step} aria-current={i + 1 === stage ? 'step' : undefined} data-complete={!!complete}>
                <span className={styles.stepNumber} aria-hidden="true">{complete ? <Check size={14} strokeWidth={2.8} /> : i + 1}</span>
                <span>{step}{complete && <span className={styles.srOnly}> (done)</span>}</span>
              </li>
            );
          })}</ol>
        </nav>
        {children}
        <nav className={styles.policyLinks} aria-label="Customer policies">
          <DocumentLink href="/privacy">Privacy</DocumentLink>
          <DocumentLink href="/terms">Terms</DocumentLink>
          {!trialPrint && <DocumentLink href="/refund-policy">Refunds</DocumentLink>}
          <DocumentLink href="/fulfilment">Pickup</DocumentLink>
          <DocumentLink href="/contact">Support</DocumentLink>
        </nav>
      </main>
    </div>
  );
}
