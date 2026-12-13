import Link from 'next/link';
import Form from 'next/form';
import type { ShopPlan } from '@prisma/client';
import { ArrowUpRight } from 'lucide-react';
import type { emptyFinanceStats } from '@/lib/admin-finance';
import { indiaDay, money, SHOP_PLANS } from '@/lib/shop-finance';
import { adminSections, Badge, formatDay, formatIndiaDay, formatIndiaTime, Metric, type AdminSection } from './AdminFinanceShared';
import { AdminHashScroll } from './AdminApp';
import CreateAdminShop from './CreateAdminShop';
import RefreshBalances from './RefreshBalances';
import { PayoutAccount, PayoutRegisterAction, PayoutWhatsApp, type PayoutSummary } from './AdminPayoutActions';
import styles from './admin-finance.module.css';

type ShopRow = {
  id: string; name: string; slug: string; status: string; owner: string; online: boolean; lastSeen: Date | null; isTestShop: boolean;
  onboarded: string; plan: ShopPlan | null; due: string | null; billingState: string;
  preparedPaise: number; paidOutPaise: number; stats: typeof emptyFinanceStats;
  payoutAccount: React.ComponentProps<typeof PayoutAccount>['account'] | null; accountUnavailable: boolean; payoutPhone: string | null; settlements: PayoutSummary[];
};

function ShopCard({ shop, day }: { shop: ShopRow; day: string }) {
  const status = shop.status === 'ACTIVE' ? 'Active' : shop.status === 'SUSPENDED' ? 'Suspended' : 'Draft';
  const appStatus = shop.online ? 'Online' : shop.lastSeen ? 'Offline' : 'Unpaired';
  const titleId = `shop-${shop.id}-name`;

  return <li>
    <Link href={{ pathname: `/admin/shops/${shop.id}`, query: { day } }} className={styles.shopCard} aria-labelledby={titleId}>
      <div className={styles.shopCardHeader}>
        <div>
          <h3 id={titleId}>{shop.name}</h3>
          {shop.owner !== '—' && <p>Owner {shop.owner}</p>}
        </div>
        <ArrowUpRight size={18} aria-hidden="true" />
      </div>
      <div className={styles.shopCardBadges}>
        <Badge tone={status === 'Active' ? 'ok' : status === 'Suspended' ? 'warn' : undefined}>{status}</Badge>
        <Badge tone={shop.online ? 'ok' : undefined}>App {appStatus.toLowerCase()}</Badge>
        {shop.isTestShop && <Badge>Test shop</Badge>}
      </div>
      <dl className={styles.shopCardStats}>
        <div><dt>Orders</dt><dd>{shop.stats.orders}{shop.stats.pending > 0 && <small>{shop.stats.pending} in progress</small>}</dd></div>
        <div><dt>Printed pages</dt><dd>{shop.stats.printedPages}</dd></div>
        <div><dt>Gross collected</dt><dd>{money(shop.stats.grossPaise)}</dd></div>
      </dl>
      <div className={styles.shopCardFooter}>
        <div>
          <strong>{shop.plan ? SHOP_PLANS[shop.plan].label : 'Plan unassigned'}</strong>
          <span>{shop.due ? `Next payment ${formatDay(shop.due)}` : shop.billingState}</span>
        </div>
        {shop.lastSeen && <div><strong>Last check-in (IST)</strong><span>{formatIndiaTime(shop.lastSeen)}</span></div>}
      </div>
    </Link>
  </li>;
}

export default function PlatformAdminUI({ shops, day, maxDay, today, sevenDays, subscriptionTotal, view, search = '', filter = '' }: {
  shops: ShopRow[]; day: string; maxDay: string; today: string; sevenDays: string;
  subscriptionTotal: number; view: Exclude<AdminSection, 'trials' | 'salesmen'>; search?: string; filter?: string;
}) {
  const total = (fn: (shop: ShopRow) => number) => shops.reduce((sum, shop) => sum + fn(shop), 0);
  const dueSoon = (shop: ShopRow) => !!shop.due && shop.due <= sevenDays;
  const reviewCount = total(s => s.stats.reviewCount);
  const wants = search.trim().toLowerCase();
  const visible = shops.filter(s => (!wants || [s.name, s.slug, s.owner].some(value => value.toLowerCase().includes(wants))) &&
    (view === 'payouts' ? filter === 'paid' ? s.settlements.some(batch => batch.status === 'PAID')
      : filter !== 'action' || s.stats.eligibleCount > 0 || s.preparedPaise > 0 || s.stats.reviewCount > 0
      : view === 'subscriptions' ? filter !== 'due' || dueSoon(s)
        : !filter || s.status === filter));
  const sorted = [...visible].sort((a, b) => view === 'subscriptions'
    ? (a.due ?? '9999').localeCompare(b.due ?? '9999') || a.name.localeCompare(b.name)
    : view === 'payouts' ? b.stats.outstandingPaise - a.stats.outstandingPaise : 0);

  return <>
    {view === 'payouts' && <AdminHashScroll />}
    <div className={styles.heading}><div>
      <h1>{adminSections[view].label}</h1>
      <p className={styles.muted}>{view === 'payouts' ? 'Balances update at midnight IST. Unpaid earnings carry forward until you record a transfer.'
        : view === 'subscriptions' ? 'Track shop plans, renewals and subscription receipts.'
        : 'See order activity and the latest check-in from each shop’s app.'}</p>
    </div><div className={styles.controls}>
      {view === 'payouts' && <RefreshBalances day={day} today={today} />}
      <CreateAdminShop today={today} />
    </div></div>
    <dl className={styles.stats}>
      {view === 'payouts' ? <>
        <Metric label="Total due" value={money(total(s => s.stats.outstandingPaise))} detail={`Unpaid through ${formatDay(day)}, including locked orders`} />
        <Metric label={day === today ? 'Earned today' : 'Earned on report day'} value={money(total(s => s.stats.dayEarnedPaise))} detail="Shop share of completed prints, including settled orders" />
        <Metric label="Earlier unpaid" value={money(total(s => s.stats.outstandingPaise - s.stats.dayOutstandingPaise))} detail="Balance carried from previous days" />
        <Metric label="Recorded payouts" value={money(total(s => s.paidOutPaise))} detail="All recorded bank transfers" />
      </> : view === 'subscriptions' ? <>
        <Metric label="Subscription receipts" value={money(subscriptionTotal)} detail="All recorded software payments" />
        <Metric label="Overdue" value={shops.filter(s => s.due && s.due < today).length} detail="Shops with a past due date" />
        <Metric label="Due within seven days" value={shops.filter(s => s.due && s.due >= today && dueSoon(s)).length} detail="Includes payments due today" />
        <Metric label="Lifetime paid" value={shops.filter(s => s.billingState === 'Lifetime paid').length} detail="Lifetime subscriptions paid in full" />
      </> : <>
        <Metric label="Shops" value={shops.length} detail={`${shops.filter(s => s.status === 'ACTIVE').length} active`} />
        <Metric label="Shop apps online" value={shops.filter(s => s.online).length} detail="Checked in within two minutes" />
        <Metric label="Printed pages" value={total(s => s.stats.printedPages)} detail="Completed print orders" />
        <Metric label="Verified gross collections" value={money(total(s => s.stats.grossPaise))} detail={`${total(s => s.stats.liveOrders)} verified customer payments`} />
      </>}
    </dl>
    {view === 'payouts' && day !== today && <p className={styles.callout}>
      Showing unpaid prints through {formatDay(day)} only. <Link className={styles.link} href="/admin?view=payouts">Show today’s balance</Link>
    </p>}
    {view === 'payouts' && reviewCount > 0 && <p className={styles.callout}>{reviewCount} older payment {reviewCount === 1 ? 'record needs' : 'records need'} verification. Open a shop’s finance page to check them with Cashfree.</p>}
    <section className={styles.panel}>
      <div className={styles.panelHeading}><div>
        <h2>{view === 'payouts' ? 'Shop payout register' : view === 'subscriptions' ? 'Renewal register' : 'Shop directory'}</h2>
        <p className={`${styles.muted} ${styles.small}`}>{view === 'payouts'
          ? 'Clear payout locks the amount for review. Transfer it once outside the dashboard, then enter the UTR and select Done.'
          : view === 'subscriptions' ? 'Manage plan dates and record software payments when received.' : 'Open a shop for its orders, device, QR and settings.'}</p>
      </div>
      <Form action="/admin" className={styles.controls} key={view + day + search + filter}>
        <input type="hidden" name="view" value={view} />
        {view === 'payouts' ? <label>Report day (IST)<input type="date" name="day" defaultValue={day} max={maxDay} required /></label> : <input type="hidden" name="day" value={day} />}
        <label>Search shops<input type="search" name="q" maxLength={120} defaultValue={search} placeholder="Name or owner" /></label>
        <label>Show<select name="filter" defaultValue={filter}>
          <option value="">All shops</option>
          {view === 'payouts' ? <><option value="action">Needs action</option><option value="paid">Paid for report day</option></> : view === 'subscriptions'
            ? <option value="due">Overdue or due soon</option> :
            <><option value="ACTIVE">Active</option><option value="DRAFT">Draft</option><option value="SUSPENDED">Suspended</option></>}
        </select></label>
        <button className={styles.button}>Apply filters</button>
      </Form></div>
      {sorted.length === 0 ? <p className={styles.empty}>No shops match these filters.</p> : view === 'shops' ?
        <ul className={styles.shopGrid} aria-label="Shop directory">
          {sorted.map(shop => <ShopCard key={shop.id} shop={shop} day={day} />)}
        </ul> :
        <div className={styles.tableWrap} role="region" aria-label="Shop records" tabIndex={0}>
          <table className={`${styles.table} ${styles.directory}`}>
            <thead><tr>
              <th scope="col">Shop</th>
              {(view === 'payouts' ? ['Payout account', day === today ? 'Earned today' : 'Earned on day', 'Earlier unpaid', 'Total due', 'Transfer'] :
                ['Onboarded', 'Plan', 'Next payment', 'Billing status']).map(label => <th key={label} scope="col">{label}</th>)}
              <th scope="col">Manage</th>
            </tr></thead>
            <tbody>{sorted.map(shop => {
              const base = `/admin/shops/${shop.id}`;
              const detail = `${base}?day=${day}`;
              const finance = `${base}/finance?day=${day}&section=${view}`;
              return <tr key={shop.id}>
                <td className={styles.shopCell}><Link className={styles.link} href={detail}>{shop.name}</Link> {shop.isTestShop && <Badge>Test</Badge>}
                  <small title={`${shop.owner} · /s/${shop.slug}`}>{shop.owner} · /s/{shop.slug}</small></td>
                {view === 'payouts' ? <>
                  <td>{shop.payoutAccount ? <PayoutAccount account={shop.payoutAccount} />
                    : <small>{shop.accountUnavailable ? 'Details unavailable' : 'No account on file'}</small>}
                    {shop.payoutPhone && <small>Contact {shop.payoutPhone}</small>}
                  </td>
                  <td>{money(shop.stats.dayEarnedPaise)}<small>{money(shop.stats.dayOutstandingPaise)} unpaid</small></td>
                  <td>{money(shop.stats.outstandingPaise - shop.stats.dayOutstandingPaise)}</td>
                  <td><strong className={styles.balance}>{money(shop.stats.outstandingPaise)}</strong>
                    <small>{shop.stats.eligibleCount + shop.stats.reservedCount} unpaid orders</small>
                    {shop.settlements.filter(batch => batch.status === 'PAID').map(batch =>
                      <details key={batch.id} id={`payout-${batch.id}`} className={styles.payoutBatch}>
                        <summary>Paid {money(batch.amountPaise)}</summary>
                        <small>{formatIndiaDay(batch.transferredAt)} · {batch.transferReference}</small>
                        <PayoutWhatsApp shopName={shop.name} number={shop.payoutPhone} payout={batch} phoneHref={finance + '&contact=1#payout-contact'} />
                      </details>)}
                  </td>
                  <td><PayoutRegisterAction shopId={shop.id} shopName={shop.name} day={day} today={today}
                    prepared={shop.settlements.find(batch => batch.status === 'PREPARED')}
                    valid={shop.settlements.every(batch => batch.status !== 'PREPARED' ||
                      (indiaDay(batch.throughDate) <= day && batch.amountPaise === shop.stats.reservedPaise && batch._count.items === shop.stats.reservedCount))}
                    available={shop.stats.eligiblePaise} /></td>
                </> : <>
                  <td>{formatDay(shop.onboarded)}</td><td>{shop.plan ? SHOP_PLANS[shop.plan].label : 'Unassigned'}
                    {shop.plan && <small>{money(SHOP_PLANS[shop.plan].amountPaise)}</small>}</td>
                  <td>{shop.due ? formatDay(shop.due) : '—'}</td>
                  <td><Badge tone={shop.due && shop.due <= today ? 'warn' : shop.billingState === 'Lifetime paid' ? 'ok' : undefined}>{shop.billingState}</Badge></td>
                </>}
                <td><div className={styles.stack}>
                  <Link className={styles.button} href={finance + (view === 'subscriptions' ? '#billing' : '#payouts')}>
                    {view === 'subscriptions' ? 'Manage plan' : 'Orders & history'}
                  </Link>
                  {view === 'payouts' && (shop.stats.reviewCount > 0 || shop.stats.refundCount > 0) &&
                    <Link className={styles.link} href={finance + '&orders=review#orders'}>
                      {shop.stats.reviewCount} verify · {shop.stats.refundCount} refunded
                    </Link>}
                </div></td>
              </tr>;
            })}</tbody>
          </table>
        </div>}
    </section>
  </>;
}
