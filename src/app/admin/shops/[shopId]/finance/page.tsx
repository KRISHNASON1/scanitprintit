import Link from 'next/link';
import Form from 'next/form';
import { notFound, redirect } from 'next/navigation';
import { ArrowLeft, Download } from 'lucide-react';
import { getPlatformAdmin } from '@/lib/admin-session';
import { emptyFinanceStats, HISTORY_PAGE_SIZE, orderFinanceStats, payoutOrders, PAYOUT_BATCH_SIZE, shopOrderHistory } from '@/lib/admin-finance';
import { billingState, indiaDay, money, payoutWindow, SHOP_PLANS } from '@/lib/shop-finance';
import { prisma } from '@/lib/prisma';
import AdminFinanceForm from '@/components/AdminFinanceForm';
import { AdminFrame, adminSectionHref, Badge, formatIndiaDay, formatIndiaTime, Metric } from '@/components/AdminFinanceShared';
import styles from '@/components/admin-finance.module.css';
import { trialState } from '@/lib/shop-trial';
import { decryptTrialPayout } from '@/lib/trial-payout';
import AdminTrialPairing from '@/components/AdminTrialPairing';
import AdminOwnerLogin from '@/components/AdminOwnerLogin';
import { MarkPayoutPaid, PayoutWhatsApp } from '@/components/AdminPayoutActions';
import { AdminHashScroll } from '@/components/AdminApp';

export const dynamic = 'force-dynamic';

const orderLabels: Record<string, string> = {
  DRAFT: 'Draft', AWAITING_PAYMENT: 'Awaiting payment', AWAITING_APPROVAL: 'Awaiting approval', PAID_QUEUED: 'Queued',
  PRINTING: 'Printing', PRINTED: 'Printed', SIMULATED_PRINTED: 'Simulated', NEEDS_ATTENTION: 'Needs attention',
  CANCELLED: 'Cancelled', CANCELLED_REFUNDED: 'Refunded', EXPIRED: 'Expired',
};

export default async function ShopFinancePage({ params, searchParams }: {
  params: Promise<{ shopId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!await getPlatformAdmin()) redirect('/admin/sign-in');
  const { shopId } = await params;
  const query = await searchParams;
  const now = new Date();
  const today = indiaDay(now);
  const window = payoutWindow(query.day, now);
  const section = query.section === 'trials' || query.section === 'subscriptions' ? query.section : 'payouts';
  const page = typeof query.page === 'string' && /^[1-9]\d*$/.test(query.page) ? Math.min(100_000, Number(query.page)) : 1;
  const orderFilter = query.orders === 'day' || query.orders === 'review' ? query.orders : 'all';
  const shop = await prisma.shop.findUnique({
    where: { id: shopId }, select: {
      name: true, slug: true, createdAt: true, isTestShop: true, billingPlan: true, billingDueAt: true, payoutPhone: true,
      trial: { select: { phone: true, startedAt: true, endsAt: true, convertedAt: true, payoutDetails: true, activationHash: true } },
      user: { select: { username: true } },
    },
  });
  if (!shop) notFound();

  const [statsRows, eligible, prepared, payouts, billingEntries, orders] = await Promise.all([
    orderFinanceStats(window, now, shopId),
    payoutOrders(prisma, shopId, window.end, PAYOUT_BATCH_SIZE),
    prisma.shopPayout.findFirst({
      where: { shopId, status: 'PREPARED' },
      include: { items: { orderBy: { order: { paidAt: 'asc' } }, include: { order: {
        select: { status: true, orderNumber: true, paidAt: true, pageCount: true, paymentReference: true, refunds: { select: { paymentReference: true } } },
      } } } },
    }),
    prisma.shopPayout.findMany({
      where: { shopId, status: { not: 'PREPARED' } }, orderBy: { createdAt: 'desc' }, take: 20,
      include: { _count: { select: { items: true } } },
    }),
    prisma.shopBillingEntry.findMany({ where: { shopId }, orderBy: { createdAt: 'desc' }, take: 20 }),
    shopOrderHistory(shopId, orderFilter, window.start, window.end, (page - 1) * HISTORY_PAGE_SIZE),
  ]);
  const stats = statsRows[0] ?? emptyFinanceStats;
  const base = `/admin/shops/${shopId}`;
  const orderHref = (filter: string, index = 1) => `?day=${window.day}&section=${section}&orders=${filter}&page=${index}#orders`;
  const exportUrl = `/api/admin/shops/${shopId}/finance/export`;
  const due = shop.billingDueAt && indiaDay(shop.billingDueAt);
  const plan = shop.billingPlan && SHOP_PLANS[shop.billingPlan];
  const planState = billingState(shop.billingPlan, shop.billingDueAt, now);
  const trial = trialState(shop.trial, now);
  const payout = shop.trial?.payoutDetails ? decryptTrialPayout(shop.trial.payoutDetails, shop.trial.activationHash) : null;
  const payoutPhone = shop.payoutPhone ?? shop.trial?.phone ?? null;
  const needsFirstPayment = trial === 'active' || trial === 'expired';
  const invalidBatch = prepared && (stats.reservedCount !== prepared.items.length || stats.reservedPaise !== prepared.amountPaise);
  const changedItems = prepared?.items.filter(({ order }) => order.status !== 'PRINTED' ||
    order.refunds.some(refund => !refund.paymentReference || refund.paymentReference === order.paymentReference)) ?? [];

  return <AdminFrame section={section} day={window.day}>
    <AdminHashScroll key={JSON.stringify([shopId, window.day, orderFilter, page, query.contact])} />
    <Link className={`${styles.link} ${styles.breadcrumb}`} href={adminSectionHref(section, window.day)}><ArrowLeft size={13} /> Dashboard</Link>
    <div className={styles.heading}><div>
      <h1>{shop.name} {shop.isTestShop && <Badge>Test shop</Badge>}</h1>
      <p className={styles.muted}>{needsFirstPayment ? 'Registered' : 'Onboarded'} {formatIndiaDay(shop.trial?.convertedAt ?? shop.createdAt)} · /s/{shop.slug}</p>
    </div><Link className={styles.button} href={`${base}?day=${window.day}${section === 'trials' ? '&section=trials' : ''}`}>Shop details & QR</Link></div>
    <dl className={styles.stats}>
      <Metric label="Ready to prepare" value={money(stats.eligiblePaise)} detail={`${stats.eligibleCount} printed orders through the report day`} />
      <Metric label="Gross on report day" value={money(stats.dayPaise)} detail={`${stats.dayOrders} verified payments before refunds`} />
      <Metric label="Gross collections · last 24h" value={money(stats.rollingPaise)} detail="Verified customer payments before refunds" />
      <Metric label="Subscription status" value={planState} detail={due ? formatIndiaDay(shop.billingDueAt) : plan?.label ?? 'Choose a plan below'} />
    </dl>
    <nav aria-label="Shop finance sections" className={styles.tabs}>
      <a href="#payouts">Payouts</a><a href="#billing">Subscription</a><a href="#orders">Orders & payments</a>
    </nav>

    <section className={styles.panel} id="payouts">
      <div className={styles.panelHeading}><div>
        <h2>Prepare a payout</h2>
        <p className={`${styles.muted} ${styles.small}`}>Printed orders with verified live payments through the selected day. Refunds go to payment review.</p>
      </div>
      <Form className={styles.controls} key={window.day} action={`${base}/finance#payouts`}>
        <input type="hidden" name="section" value={section} />
        <label>Report day (IST)<input type="date" name="day" defaultValue={window.day} max={window.today} required /></label>
        <button className={styles.button}>Apply date</button>
      </Form></div>
      <div className={styles.formBody}>
        {payout ? <details>
          <summary>Show shop payout details</summary>
          {payout.method === 'upi' ? <p><strong>UPI ID</strong> {payout.upiId}</p> : <>
            <p><strong>Account holder</strong> {payout.accountHolder}</p>
            <p><strong>Account number</strong> {payout.accountNumber}</p>
            <p><strong>IFSC</strong> {payout.ifsc}</p>
          </>}
        </details> : <p className={styles.muted}>{shop.trial?.payoutDetails ? 'Payout details could not be loaded.' : 'No payout details on file.'}</p>}
        <details className={styles.details} id="payout-contact" open={query.contact === '1' || undefined}>
          <summary>WhatsApp payout contact{payoutPhone ? ` · ${payoutPhone}` : ''}</summary>
          <AdminFinanceForm shopId={shopId} payload={{ action: 'setPayoutPhone' }} label="Save WhatsApp number">
            <label>Shop mobile number<input type="tel" name="phone" defaultValue={payoutPhone ?? ''} required maxLength={28} /></label>
          </AdminFinanceForm>
        </details>
      </div>
      {prepared ? <>
        <div className={styles.formBody}>
          <p><strong>{money(prepared.amountPaise)}</strong> · {prepared.items.length} orders · through {formatIndiaDay(prepared.throughDate)}</p>
          <p className={styles.muted}>Confirm the amount and cleared funds in your gateway or bank. Make the transfer separately, then log the actual transfer below.</p>
          {changedItems.length > 0 && <p className={styles.callout}>{changedItems.length} prepared {changedItems.length === 1 ? 'order has' : 'orders have'} changed or been refunded. Review those orders before sending any money.</p>}
        </div>
        <div className={styles.tableWrap} role="region" aria-label="Prepared payout orders" tabIndex={0}>
          <table className={styles.table}><thead><tr><th>Order</th><th>Payment time (IST)</th><th>Pages</th><th>Shop amount</th><th>Current eligibility</th></tr></thead>
          <tbody>{prepared.items.map(({ order, orderId, amountPaise }) => <tr key={orderId}>
            <td>#{order.orderNumber}</td><td>{formatIndiaTime(order.paidAt)}</td><td>{order.pageCount}</td><td className={styles.amount}>{money(amountPaise)}</td>
            <td>{changedItems.some(item => item.orderId === orderId) ? <Badge tone="warn">Review</Badge> : <Badge tone="ok">Eligible</Badge>}</td>
          </tr>)}</tbody></table>
        </div>
        <div className={styles.panelHeading}>
          {invalidBatch ? <p className={styles.callout}>Transfer on hold. Check the report date, order amounts and refunds.</p>
            : <MarkPayoutPaid key={prepared.id} shopId={shopId} payout={prepared} today={today} />}
          <div className={styles.rowActions}>
            <a className={styles.button} href={exportUrl + '?payout=' + prepared.id}><Download size={14} /> Batch CSV</a>
            <AdminFinanceForm shopId={shopId} payload={{ action: 'voidPayout', payoutId: prepared.id }} label="Void prepared payout"
              confirmText="Void this batch only if the transfer was never sent. Release its orders for another payout?" />
          </div>
        </div>
      </> : <div className={styles.formBody}>
        {eligible.length ? <div className={styles.bar}>
          <span><strong>{money(eligible.reduce((sum, item) => sum + item.amountPaise, 0))}</strong> in the next batch of {eligible.length} orders{stats.eligibleCount > eligible.length ? ` · ${stats.eligibleCount - eligible.length} available for a later batch` : ''}</span>
          <AdminFinanceForm shopId={shopId} payload={{ action: 'preparePayout', day: window.day }} label="Prepare payout" primary />
        </div> : <p className={styles.muted}>No eligible unpaid orders through this day.</p>}
      </div>}
    </section>

    <section className={styles.panel}>
      <div className={styles.panelHeading}><div><h2>Payout history</h2><p className={styles.muted}>Latest 20 closed batches</p></div>
        <a className={styles.button} href={exportUrl}><Download size={14} /> Full history CSV</a></div>
      {payouts.length ? <div className={styles.tableWrap} role="region" aria-label="Payout history" tabIndex={0}>
        <table className={styles.table}><thead><tr><th>Through (IST)</th><th>Status</th><th>Orders</th><th>Amount</th><th>Transfer date</th><th>Reference</th><th>Record</th></tr></thead>
          <tbody>{payouts.map(payout => <tr key={payout.id}>
            <td>{formatIndiaDay(payout.throughDate)}</td><td><Badge tone={payout.status === 'PAID' ? 'ok' : undefined}>{payout.status === 'PAID' ? 'Transferred' : 'Voided'}</Badge></td>
            <td>{payout._count.items}</td><td>{money(payout.amountPaise)}</td><td>{formatIndiaDay(payout.transferredAt)}</td>
            <td>{payout.transferReference ?? '—'}</td><td><div className={styles.controls}>
              <a className={styles.link} href={exportUrl + '?payout=' + payout.id}>Batch CSV</a>
              <PayoutWhatsApp shopName={shop.name} number={payoutPhone} payout={payout}
                phoneHref={`?day=${window.day}&section=${section}&contact=1#payout-contact`} />
            </div></td>
          </tr>)}</tbody></table></div> : <p className={styles.empty}>No closed payouts.</p>}
    </section>

    <section className={styles.panel} id="billing">
      <div className={styles.panelHeading}><div><h2>Software subscription</h2>
        <p className={styles.muted}>{plan ? `${plan.label} · ${money(plan.amountPaise)} · ${planState}` : 'This shop has no plan assigned.'}</p></div>
        <a className={styles.button} href={exportUrl + '?type=subscriptions'}><Download size={14} /> Billing CSV</a>
      </div>
      {needsFirstPayment ? <div className={styles.formBody}>
        <div className={styles.details}>
          <h3>Client onboarding</h3>
          <p className={styles.muted}>Review the trial and record the first payment to activate the plan.</p>
          <Link className={styles.primary} href={`${base}/trial?day=${window.day}`}>Manage trial</Link>
        </div>
      </div> : <div className={`${styles.formBody} ${styles.split}`}>
        <details className={styles.details} open={!plan || undefined}>
          <summary>{plan ? 'Change plan or due date' : 'Assign a plan'}</summary>
          <AdminFinanceForm key={shop.billingPlan + String(due)} shopId={shopId} payload={{ action: 'setPlan' }} label="Save plan">
            <label>Plan<select name="plan" defaultValue={shop.billingPlan ?? 'MONTHLY'}>
              {Object.entries(SHOP_PLANS).map(([id, option]) => <option key={id} value={id}>{option.label} · {money(option.amountPaise)}</option>)}
            </select></label>
            <label>Next payment due (IST)<input name="date" type="date" defaultValue={due ?? today} required /></label>
          </AdminFinanceForm>
        </details>
        {plan && due && <details className={styles.details}>
          <summary>Record {money(plan.amountPaise)} received</summary>
          <p className={styles.small}>Covers the period starting {formatIndiaDay(shop.billingDueAt)}.</p>
          <AdminFinanceForm key={shop.billingPlan + due} shopId={shopId} payload={{ action: 'recordSubscription', plan: shop.billingPlan!, due }} label="Record plan payment" primary>
            <label>Payment reference<input name="reference" required minLength={3} maxLength={120} /></label>
            <label>Date received (IST)<input type="date" name="date" defaultValue={today} max={today} required /></label>
          </AdminFinanceForm>
        </details>}
      </div>}
      {shop.trial && <div className={styles.formBody}><div className={styles.details}>
        <strong>{trial === 'converted' ? 'Trial converted to a paid plan' : trial === 'expired' ? 'Trial ended' : 'Trial active'}</strong>
        <p className={styles.muted}>{shop.trial.phone} · {formatIndiaTime(shop.trial.startedAt)} to {formatIndiaTime(shop.trial.endsAt)} IST</p>
        {trial === 'converted' && <p className={styles.small}>This shop appears in <Link className={styles.link} href={adminSectionHref('shops', window.day)}>Shops & activity</Link>.</p>}
        <AdminTrialPairing shopId={shopId} />
      </div></div>}
      {!needsFirstPayment && <div className={styles.formBody}><AdminOwnerLogin shopId={shopId} username={shop.user?.username ?? null} /></div>}
      {billingEntries.length ? <div className={styles.tableWrap} role="region" aria-label="Subscription history" tabIndex={0}>
        <table className={styles.table}><thead><tr><th>Recorded (IST)</th><th>Entry</th><th>Plan</th><th>Amount</th><th>Reference</th><th>Received</th><th>Next due</th></tr></thead>
          <tbody>{billingEntries.map(entry => <tr key={entry.id}><td>{formatIndiaTime(entry.createdAt)}</td>
            <td>{entry.reference ? 'Payment' : 'Plan set'}</td><td>{SHOP_PLANS[entry.plan].label}</td>
            <td>{entry.amountPaise === null ? '—' : money(entry.amountPaise)}</td><td>{entry.reference ?? '—'}</td>
            <td>{formatIndiaDay(entry.receivedAt)}</td><td>{entry.reference && entry.plan === 'LIFETIME' ? 'Lifetime paid' : formatIndiaDay(entry.nextDueAt)}</td></tr>)}</tbody></table>
      </div> : <p className={styles.empty}>No billing history yet.</p>}
    </section>

    <section className={styles.panel} id="orders">
      <div className={styles.panelHeading}><div><h2>Orders & payments</h2>
        <p className={styles.muted}>Capture and print times in IST. Verify older payment records against Cashfree.</p></div>
        <nav aria-label="Order filters" className={styles.tabs}>
          {[['all', 'All orders'], ['day', 'Report day'], ['review', 'Payment review']].map(([value, label]) =>
            <Link key={value} href={orderHref(value)} aria-current={orderFilter === value ? 'page' : undefined}>{label}</Link>)}
        </nav>
      </div>
      {orders.length ? <div className={styles.tableWrap} role="region" aria-label="Orders and payments" tabIndex={0}><table className={styles.table}>
        <thead><tr><th>Order</th><th>Print status</th><th>Order amount</th><th>Paid at / reference</th><th>Printed at</th><th>Payout</th><th>Payment review</th></tr></thead>
        <tbody>{orders.slice(0, HISTORY_PAGE_SIZE).map(order => <tr key={order.id}>
          <td>#{order.orderNumber}<small>{formatIndiaTime(order.createdAt)}</small></td>
          <td><Badge tone={order.status === 'PRINTED' ? 'ok' : undefined}>{orderLabels[order.status] ?? order.status}</Badge></td>
          <td>{money(order.totalPaise)}</td>
          <td>{formatIndiaTime(order.paidAt)}<small>{order.paymentReference ?? '—'}</small>
            {(order.paymentIsTest || order.paymentEnvironment === 'SANDBOX') && <Badge>Test payment</Badge>}</td>
          <td>{formatIndiaTime(order.printedAt)}</td>
          <td>{order.payoutStatus === 'PAID' ? 'Transferred' : order.payoutStatus === 'PREPARED' ? 'Prepared' : '—'}</td>
          <td>
            {order.refundPaise > 0 && <Badge tone="warn">{money(order.refundPaise)} refunded</Badge>}
            {order.cashfreeOrderId && (!order.paidAt || order.refundPaise > 0) &&
              <AdminFinanceForm shopId={shopId} payload={{ action: 'reconcile', orderId: order.id }} label="Verify with Cashfree" />}
          </td>
        </tr>)}</tbody>
      </table></div> : <p className={styles.empty}>No orders match this filter.</p>}
      {(page > 1 || orders.length > HISTORY_PAGE_SIZE) && <div className={styles.pager}>
        {page > 1 && <Link className={styles.button} href={orderHref(orderFilter, page - 1)}>Previous</Link>}
        <span>Page {page}</span>
        {orders.length > HISTORY_PAGE_SIZE && <Link className={styles.button} href={orderHref(orderFilter, page + 1)}>Next</Link>}
      </div>}
    </section>
  </AdminFrame>;
}
