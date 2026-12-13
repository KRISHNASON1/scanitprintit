import { Printer, LogOut } from 'lucide-react';
import { Badge, Metric, formatIndiaDay } from '@/components/AdminFinanceShared';
import styles from '@/components/admin-finance.module.css';
import { salesDashboard } from '@/lib/sales-dashboard';
import { money, SHOP_PLANS } from '@/lib/shop-finance';
import { signOutSales } from './actions';
import { SalesProfile, SalesSignIn, SalesRefresh } from './Controls';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Sales dashboard · ScanItPrintIt', robots: { index: false, follow: false } };

export default async function SalesPage() {
  const report = await salesDashboard();
  return <div className={styles.shell + ' ' + styles.salesShell}>
    <main className={styles.main}>
      <header className={styles.bar}>
        <div className={styles.brand}><Printer aria-hidden="true" /><span>ScanItPrintIt<small>Sales dashboard</small></span></div>
        {report && <form action={signOutSales}><button className={styles.button}><LogOut size={15} />Sign out</button></form>}
      </header>
      {!report ? <SalesSignIn /> : <>
        <div className={styles.heading}><div>
          <h1>{report.name || 'Sales dashboard'}</h1>
          <p className={styles.muted}>Your rate is <strong>{money(report.commissionPaise)}</strong> per eligible shop. Each shop earns commission once.</p>
        </div><SalesRefresh /></div>
        <SalesProfile key={report.username} username={report.username} name={report.name} phone={report.phone} />
        <dl className={styles.stats}>
          <Metric label="Commission due" value={money(report.pendingPaise)} detail="Eligible shops awaiting payment" />
          <Metric label="Total paid" value={money(report.paidPaise)} detail="Transfers recorded by admin" />
          <Metric label="Assigned shops" value={report.shops.length} detail="Currently linked to you" />
          <Metric label="Active shops" value={report.activeCount} detail="Current paid subscriptions" />
        </dl>
        <section className={styles.panel}>
          <div className={styles.panelHeading}><h2>My shops</h2><span className={styles.muted}>Latest assignments first</span></div>
          {report.shops.length ? <div className={styles.tableWrap}><table className={styles.table}>
            <thead><tr><th>Shop</th><th>Subscription</th><th>My commission</th><th>Assigned</th></tr></thead>
            <tbody>{report.shops.map(shop => <tr key={shop.id}>
              <td><strong>{shop.name}</strong><small>Shop ID · {shop.code}</small></td>
              <td>{shop.plan ? <Badge tone="ok">Active · {SHOP_PLANS[shop.plan].label}</Badge> : <Badge>Inactive</Badge>}</td>
              <td>{shop.paid !== null ? <Badge tone="ok">{money(shop.paid)} paid</Badge>
                : shop.previouslyPaid ? 'Previously settled'
                : shop.plan && report.commissionPaise > 0 ? <strong className={styles.balance}>{money(report.commissionPaise)} due</strong> : 'No commission due'}</td>
              <td>{formatIndiaDay(shop.assignedAt)}</td>
            </tr>)}</tbody>
          </table></div> : <p className={styles.empty}>Your shops will appear here when an admin assigns them to you.</p>}
        </section>
        <section className={styles.panel}>
          <div className={styles.panelHeading}><h2>Commission history</h2><span className={styles.muted}>Dates in IST</span></div>
          {report.payments.length ? <div className={styles.tableWrap}><table className={styles.table}>
            <thead><tr><th>Shop</th><th>Paid</th><th>Reference / UTR</th><th>Recorded</th></tr></thead>
            <tbody>{report.payments.map(payment => <tr key={payment.shopId}>
              <td>{payment.shop.name}</td><td><strong>{money(payment.amountPaise)}</strong></td>
              <td>{payment.reference}</td><td>{formatIndiaDay(payment.recordedAt)}</td>
            </tr>)}</tbody>
          </table></div> : <p className={styles.empty}>No commission payments recorded yet.</p>}
        </section>
      </>}
    </main>
  </div>;
}
