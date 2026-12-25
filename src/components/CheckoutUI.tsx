'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, Check, CheckCircle2, CircleAlert, Clock3, Copy, File, LoaderCircle, LockKeyhole, Printer, RotateCcw, Wallet } from 'lucide-react';
import { SUPPORT_EMAIL } from '@/lib/marketing';
import { CustomerPrintFrame, rupees } from './CustomerPrintFrame';
import PrintQueueVoice from './PrintQueueVoice';
import styles from './customer-print.module.css';

declare global {
  interface Window {
    Cashfree?: (config: { mode: string }) => {
      checkout: (opts: { paymentSessionId: string; redirectTarget: '_self' }) => Promise<{ error?: { message?: string } } | undefined>;
    };
  }
}

let cashfreeLoader: Promise<void> | undefined;
function loadCashfreeSDK() {
  if (window.Cashfree) return Promise.resolve();
  cashfreeLoader ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    const fail = () => {
      window.clearTimeout(timer);
      script.remove();
      reject(new Error('Cashfree could not load. Check your connection and try again.'));
    };
    const timer = window.setTimeout(fail, 12_000);
    script.src = 'https://sdk.cashfree.com/js/v3/cashfree.js';
    script.async = true;
    script.onload = () => {
      window.clearTimeout(timer);
      if (window.Cashfree) resolve();
      else fail();
    };
    script.onerror = fail;
    document.head.appendChild(script);
  }).catch(error => {
    cashfreeLoader = undefined;
    throw error;
  });
  return cashfreeLoader;
}

const states = {
  AWAITING_APPROVAL: { title: 'Waiting for the shop', description: 'The shop will review your order before printing.', icon: Clock3, tone: 'quiet' },
  PAID_QUEUED: { title: 'In the print queue', description: 'Your files will print as soon as the printer is available.', icon: CheckCircle2, tone: 'success' },
  PRINTING: { title: 'Printing your files', description: 'Keep your order number handy for pickup.', icon: Printer, tone: 'success' },
  PRINTED: { title: 'Ready to collect', description: 'Show your order number at the shop counter to collect your prints.', icon: CheckCircle2, tone: 'success' },
  SIMULATED_PRINTED: { title: 'Test order complete', description: 'This order was processed in the shop’s test mode.', icon: CheckCircle2, tone: 'success' },
  NEEDS_ATTENTION: { title: 'Please check at the counter', description: 'The shop needs to review this order. Show them your order number.', icon: CircleAlert, tone: 'warn' },
  CANCELLED: { title: 'Order cancelled', description: 'Ask at the counter if you need help with this order.', icon: CircleAlert, tone: 'warn' },
  CANCELLED_REFUNDED: { title: 'Order refunded', description: 'The shop cancelled this order and issued a refund.', icon: CircleAlert, tone: 'warn' },
  EXPIRED: { title: 'Order expired', description: 'Start a new print order to upload your files again.', icon: CircleAlert, tone: 'warn' },
};
const terminal = new Set(['PRINTED', 'SIMULATED_PRINTED', 'CANCELLED', 'CANCELLED_REFUNDED', 'EXPIRED']);

export type PrintOrderView = {
  id: string;
  orderNumber: string;
  customerName: string | null;
  shop: { name: string; slug: string };
  files: { id: string; originalName: string }[];
  status: string;
  trialPrint: boolean;
  paymentPauseReason?: string;
  pageCount: number;
  totalAmount: number;
  settings: { mode?: string; sides?: string; copies?: number; pricePerPage?: number; basePricePerPage?: number; bulkFromPages?: number } | null;
};

export default function CheckoutUI({ order }: { order: PrintOrderView }) {
  const [status, setStatus] = useState(order.status);
  const [copied, setCopied] = useState(false);
  const [paying, setPaying] = useState(false);
  const [payError, setPayError] = useState('');
  const [customerName, setCustomerName] = useState(order.customerName ?? '');
  const [statusError, setStatusError] = useState(false);
  const paymentActive = useRef(false);
  const statusRequest = useRef(false);
  const isPayable = status === 'AWAITING_PAYMENT';
  const isTerminal = terminal.has(status);
  const result = states[status as keyof typeof states] ?? states.NEEDS_ATTENTION;
  const StatusIcon = result.icon;
  const inPrintQueue = status === 'PAID_QUEUED' || status === 'PRINTING';
  const confirmed = result.tone === 'success' || status === 'AWAITING_APPROVAL';
  const amount = rupees.format(order.totalAmount);
  const reviewDescription = order.paymentPauseReason
    ? 'Check your files and print settings.' : 'Check your files and settings before paying.';

  const checkStatus = useCallback(async () => {
    if (statusRequest.current) return;
    statusRequest.current = true;
    try {
      const response = await fetch(`/api/orders/${order.id}/status`, {
        cache: 'no-store', signal: AbortSignal.timeout(8_000),
      });
      if (!response.ok) throw new Error('Status unavailable');
      const data = await response.json();
      if (typeof data.status !== 'string') throw new Error('Status unavailable');
      setStatus(data.status);
      setStatusError(false);
    } catch {
      setStatusError(true);
    } finally {
      statusRequest.current = false;
    }
  }, [order.id]);

  const paymentsPaused = isPayable && !!order.paymentPauseReason;
  useEffect(() => {
    if (isTerminal) return;
    const initial = window.setTimeout(() => { void checkStatus(); }, 0);
    // While payments are paused the order cannot move on: check on load and on return, not every 5 seconds.
    const interval = paymentsPaused ? undefined : window.setInterval(() => { if (!document.hidden) void checkStatus(); }, 5000);
    const onFocus = () => { if (!document.hidden) void checkStatus(); };
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [checkStatus, isTerminal, paymentsPaused]);

  async function copyOrderNumber() {
    try {
      await navigator.clipboard.writeText(order.orderNumber);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2200);
    } catch {
      setCopied(false);
    }
  }

  async function pay(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (paymentActive.current || !isPayable || order.paymentPauseReason) return;
    const name = customerName.trim();
    if (!name) {
      setPayError('Enter the name you’ll give at the counter.');
      return;
    }
    paymentActive.current = true;
    setPaying(true);
    setPayError('');
    try {
      await loadCashfreeSDK();
      const response = await fetch('/api/payment/create', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderId: order.id, customerName: name }),
        signal: AbortSignal.timeout(20_000),
      });
      const data = await response.json();
      if (response.status === 409 && /already been paid/.test(data.error || '')) {
        await checkStatus();
        return;
      }
      if (!response.ok || !data.payment_session_id) throw new Error(data.error || 'Could not start payment.');
      const mode = data.mode === 'production' ? 'production' : 'sandbox';
      const payment = await window.Cashfree!({ mode }).checkout({ paymentSessionId: data.payment_session_id, redirectTarget: '_self' });
      if (payment?.error) throw new Error(payment.error.message || 'Payment could not be started.');
      await checkStatus();
    } catch (cause) {
      setPayError(cause instanceof Error ? cause.message : 'Payment could not be started. Please try again.');
    } finally {
      paymentActive.current = false;
      setPaying(false);
    }
  }

  const newOrderHref = `/s/${encodeURIComponent(order.shop.slug)}`;
  const reportSubject = encodeURIComponent(`ScanItPrintIt issue for order #${order.orderNumber}`);
  const reportBody = encodeURIComponent(`Order: #${order.orderNumber}\nShop: ${order.shop.name}\n\nWhat went wrong?\n`);
  const reportHref = `mailto:${SUPPORT_EMAIL}?subject=${reportSubject}&body=${reportBody}`;
  const pickupName = order.customerName || customerName.trim();
  const summary = (
    <section className={styles.card} aria-labelledby="summary-heading">
      <div className={styles.cardHeader}><h2 id="summary-heading">Print summary</h2></div>
      <dl className={styles.summary}>
        <div><dt>Colour</dt><dd>{order.settings?.mode === 'COLOR' ? 'Colour' : 'Black & white'}</dd></div>
        <div><dt>Paper sides</dt><dd>{order.settings?.sides === 'DOUBLE' ? 'Double-sided' : 'Single-sided'}</dd></div>
        <div><dt>Copies</dt><dd>{order.settings?.copies ?? 1}</dd></div>
        <div><dt>Printed pages</dt><dd>{order.pageCount}</dd></div>
        {!order.trialPrint && typeof order.settings?.pricePerPage === 'number' && (
          <div><dt>Price per page</dt><dd>{rupees.format(order.settings.pricePerPage)}</dd></div>
        )}
        {!order.trialPrint && order.settings?.bulkFromPages && order.settings.basePricePerPage && order.settings.pricePerPage !== undefined && (
          <div className={styles.bulkApplied}><dt>Bulk discount</dt><dd>
            {order.settings.bulkFromPages}+ pages · you save {rupees.format((order.settings.basePricePerPage - order.settings.pricePerPage) * order.pageCount)}
          </dd></div>
        )}
      </dl>
      {order.files.length > 0 && (
        <details className={styles.fileDetails} open={isPayable || undefined}>
          <summary>{order.files.length} {order.files.length === 1 ? 'file' : 'files'} in this order</summary>
          <ul className={styles.fileList}>{order.files.map(file => (
            <li className={styles.fileRow} key={file.id}>
              <span className={styles.fileIcon} aria-hidden="true"><File size={18} /></span>
              <div className={styles.fileText}><strong title={file.originalName}>{file.originalName}</strong></div>
            </li>
          ))}</ul>
        </details>
      )}
    </section>
  );
  return (
    <CustomerPrintFrame shop={order.shop.name} stage={isPayable || order.trialPrint || status === 'EXPIRED' ? 2 : 3} trialPrint={order.trialPrint}
      done={status === 'PRINTED' || status === 'SIMULATED_PRINTED'}>
      {!isPayable && <section className={`${styles.hero} ${styles.checkoutHero}`} data-tone={result.tone}>
        <div className={styles.heroContent}>
          <div aria-live="polite" aria-atomic="true">
            {confirmed && <p className={styles.confirmation}>{order.trialPrint ? 'Thank you! Free trial order received' : 'Thank you! Payment received'}</p>}
            <h1>{result.title}</h1>
            <p>{result.description}</p>
          </div>
          {inPrintQueue && <PrintQueueVoice key={order.id} orderId={order.id} printing={status === 'PRINTING'} />}
        </div>
        <span className={styles.heroStatus} key={confirmed ? (status === 'PRINTED' ? 'ready' : 'confirmed') : 'default'} data-confirmed={confirmed} aria-hidden="true">
          <StatusIcon size={34} />
        </span>
      </section>}

      <div className={styles.columns}>
        {isPayable && summary}
        <section className={`${styles.card} ${styles.paymentCard}`} data-confirmed={confirmed} aria-labelledby="payment-heading">
          <div className={styles.cardHeader}><h2 id="payment-heading">{isPayable ? 'Review & pay' : 'Your order number'}</h2></div>
          {isPayable && <p className={styles.fieldHint}>{reviewDescription}</p>}
          {isPayable && order.paymentPauseReason ? (
            <p className={styles.notice}>{order.paymentPauseReason}</p>
          ) : isPayable ? (
            <form id="pay-form" onSubmit={pay} className={styles.payForm}>
              <div className={styles.total}><span>Total to pay</span><strong>{amount}</strong></div>
              <label className={styles.nameLabel} htmlFor="pickup-name">Your name</label>
              <input id="pickup-name" name="name" autoComplete="name" placeholder="Enter your name" value={customerName}
                maxLength={100} required disabled={paying} aria-describedby="name-help" onChange={event => {
                  setCustomerName(event.target.value); setPayError('');
                }} />
              <p id="name-help" className={styles.fieldHint}>The shop uses this name at pickup.</p>
              {payError && <p className={styles.error} role="alert">{payError}</p>}
              <p className={styles.securePay}><LockKeyhole size={14} /> UPI, cards and netbanking via Cashfree</p>
            </form>
          ) : (
            <div className={styles.pickup}>
              <div className={styles.pickupCode}>
                <strong>{order.orderNumber}</strong>
                <button type="button" className={styles.iconButton} aria-label="Copy order number" onClick={copyOrderNumber}>
                  {copied ? <Check size={19} /> : <Copy size={18} />}
                </button>
              </div>
              <p aria-live="polite">{copied ? 'Order number copied' : pickupName ? `Pickup name: ${pickupName}` : order.shop.name}</p>
              {order.trialPrint ? <p>Free trial print. No payment required.</p> : <div className={styles.total}><span>Order total</span><strong>{amount}</strong></div>}
              <a className={`${styles.primary} ${styles.printAgain}`} href={newOrderHref}><RotateCcw size={17} aria-hidden="true" /> Print again</a>
            </div>
          )}
        </section>
        {!isPayable && summary}
      </div>
      {statusError && !isTerminal && (
        <p className={styles.notice} role="status">Live status is unavailable. <button type="button" className={styles.inlineButton} onClick={checkStatus}>Check again</button></p>
      )}
      {isPayable && !order.paymentPauseReason && (
        <div className={styles.pillDock}>
          <div className={styles.payPill}>
            <button className={styles.pillPrimary} type="submit" form="pay-form" data-busy={paying || undefined} disabled={paying}>
              {paying ? <><LoaderCircle size={18} className={styles.spinner} /> Opening payment…</>
                : <><Wallet size={19} className={styles.pillIcon} aria-hidden="true" /> Pay {amount.replace(/\.00$/, '')}</>}
            </button>
          </div>
        </div>
      )}
      {isPayable && <div className={styles.checkoutFooter}>
        <span className={styles.reference}>Order #{order.orderNumber}</span>
        <a href={newOrderHref}><ArrowLeft size={15} aria-hidden="true" /> Start a new order</a>
      </div>}
      <section className={styles.orderSupport} aria-label="Order support">
        <p>Ask the shop owner for help first. If they can’t resolve the issue, email ScanItPrintIt with your order number.</p>
        <a href={reportHref}>Report an issue</a>
      </section>
    </CustomerPrintFrame>
  );
}
