import Link from 'next/link';
import { Download } from 'lucide-react';
import { HISTORY_PAGE_SIZE, paymentStatus, type shopOrderHistory } from '@/lib/admin-finance';
import { money } from '@/lib/shop-finance';
import { Badge, formatDay, formatIndiaTime, type AdminSection } from './AdminFinanceShared';
import AdminFinanceForm from './AdminFinanceForm';
import styles from './admin-finance.module.css';

const orderLabels: Record<string, string> = {
  DRAFT: 'Draft', AWAITING_PAYMENT: 'Awaiting payment', AWAITING_APPROVAL: 'Awaiting approval', PAID_QUEUED: 'Queued',
  PRINTING: 'Printing', PRINTED: 'Printed', SIMULATED_PRINTED: 'Simulated', NEEDS_ATTENTION: 'Needs attention',
  CANCELLED: 'Cancelled', CANCELLED_REFUNDED: 'Cancelled & refunded', EXPIRED: 'Expired',
};

export default function AdminOrderHistory({ shopId, shopName, day, section, history }: {
  shopId: string; shopName: string; day: string; section: AdminSection; history: Awaited<ReturnType<typeof shopOrderHistory>>;
}) {
  const { orders, filter, page, hasNext } = history;
  const offset = (page - 1) * HISTORY_PAGE_SIZE;
  const href = (value: string, index = 1) => `?day=${day}&section=${section}&orders=${value}&page=${index}#orders`;
  const filters = [['all', 'All orders'], ['day', 'Paid on ' + formatDay(day)], ['review', 'Payment review']];
  return <section className={styles.panel} id="orders" aria-labelledby="history-title">
    <div className={styles.panelHeading}>
      <div>
        <h2 id="history-title">Order history</h2>
        <p className={`${styles.small} ${styles.muted}`}>{shopName} · Newest first · Times in IST</p>
      </div>
      <a className={styles.button} href={`/api/admin/shops/${shopId}/finance/export?type=orders`}>
        <Download size={15} aria-hidden="true" /> Download all orders CSV
      </a>
    </div>
    <nav aria-label="Order filters" className={`${styles.tabs} ${styles.historyFilters}`}>
      {filters.map(([value, label]) => <Link key={value} href={href(value)} aria-current={filter === value ? 'page' : undefined}>{label}</Link>)}
    </nav>
    {orders.length ? <div key={href(filter, page)} className={`${styles.tableWrap} ${styles.history}`} role="region" aria-label="Shop orders" tabIndex={0}>
      <table className={styles.table}>
        <thead><tr>{['Order / ID', 'Amount', 'Payment', 'Print status', 'Print details', 'Payout'].map(label =>
          <th key={label} scope="col">{label}</th>)}</tr></thead>
        <tbody>{orders.map(order => {
          const payment = paymentStatus(order);
          return <tr key={order.id}>
            <td data-label="Order / ID">
              <strong>#{order.orderNumber}</strong>
              <small>{formatIndiaTime(order.createdAt)}</small>
              <small className={styles.orderId}>{order.id}</small>
            </td>
            <td data-label="Amount">
              <strong>{money(order.totalPaise)}</strong>
              {order.refundPaise > 0 && <small>{money(order.refundPaise)} refunded</small>}
            </td>
            <td data-label="Payment">
              <Badge tone={payment === 'Paid' ? 'ok' : order.needsReview || order.refundPaise > 0 ? 'warn' : undefined}>{payment}</Badge>
              {order.testPayment && payment !== 'Test payment' && <Badge>Test</Badge>}
              {order.paidAt && <small>{formatIndiaTime(order.paidAt)}</small>}
              {order.paymentReference && <small>Ref. {order.paymentReference}</small>}
              {order.cashfreeOrderId && (!order.paidAt || order.refundPaise > 0) &&
                <AdminFinanceForm shopId={shopId} payload={{ action: 'reconcile', orderId: order.id }} label="Verify with Cashfree" />}
            </td>
            <td data-label="Print status">
              <Badge tone={order.status === 'PRINTED' ? 'ok' : order.status === 'NEEDS_ATTENTION' ? 'warn' : undefined}>
                {orderLabels[order.status] ?? order.status}
              </Badge>
              {order.printedAt && <small>{formatIndiaTime(order.printedAt)}</small>}
            </td>
            <td data-label="Print details">
              {order.pageCount} {order.pageCount === 1 ? 'page' : 'pages'}{order.mode && ' · ' + order.mode}
              {order.customerName && <small>{order.customerName}</small>}
            </td>
            <td data-label="Payout">{order.payoutStatus === 'PAID' ? 'Transferred' : order.payoutStatus === 'PREPARED' ? 'Prepared' : '—'}</td>
          </tr>;
        })}</tbody>
      </table>
    </div> : <p className={styles.empty}>{filter === 'all' && page === 1 ? 'No orders yet.' : 'No orders match this filter.'}</p>}
    {(page > 1 || hasNext) && <nav className={styles.pager} aria-label="Order pages">
      {orders.length > 0 && <span className={styles.muted}>Orders {offset + 1}–{offset + orders.length}</span>}
      {page > 1 && <Link className={styles.button} href={href(filter, page - 1)}>Previous</Link>}
      <span>Page {page}</span>
      {hasNext && <Link className={styles.button} href={href(filter, page + 1)}>Next</Link>}
    </nav>}
  </section>;
}
