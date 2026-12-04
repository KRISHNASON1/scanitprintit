import Link from 'next/link';
import type { ShopPlan } from '@prisma/client';
import { ArrowUpRight } from 'lucide-react';
import type { emptyFinanceStats } from '@/lib/admin-finance';
import { money, SHOP_PLANS } from '@/lib/shop-finance';
import { AdminFrame, adminSections, Badge, formatDay, formatIndiaDay, Metric, type AdminSection } from './AdminFinanceShared';
import CreateAdminShop from './CreateAdminShop';
import AdminFinanceForm from './AdminFinanceForm';
import { PayoutRegisterAction, type PayoutSummary } from './AdminPayoutActions';
import styles from './admin-finance.module.css';

type ShopRow = {
  id: string; name: string; slug: string; status: string; owner: string; online: boolean; lastSeen: string | null; isTestShop: boolean;
  onboarded: string; plan: ShopPlan | null; due: string | null; billingState: string;
  preparedPaise: number; paidOutPaise: number; stats: typeof emptyFinanceStats;
  payoutPhone: string | null; settlements: PayoutSummary[];
};

function ShopCard({ shop, day }: { shop: ShopRow; day: string }) {
  const status = shop.status === 'ACTIVE' ? 'Active' : shop.status === 'SUSPENDED' ? 'Suspended' : 'Draft';
  const appStatus = shop.online ? 'Online' : shop.lastSeen ? 'Offline' : 'Unpaired';
  const titleId = `shop-${shop.id}-name`;

  return <li>
    <Link href={{ pathname: `/admin/shops/${shop.id}`, query: { day } }} className={styles.shopCard} aria-labelledby={titleId} prefetch={false}>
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
        {shop.lastSeen && <div><strong>Last check-in (IST)</strong><span>{shop.lastSeen}</span></div>}
      </div>
    </Link>
  </li>;
}

export default function PlatformAdminUI({ shops, day, maxDay, today, sevenDays, subscriptionTotal, view, search = '', filter = '' }: {
  shops: ShopRow[]; day: string; maxDay: string; today: string; sevenDays: string;
  subscriptionTotal: number; view: Exclude<AdminSection, 'trials'>; search?: string; filter?: string;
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
    : view === 'payouts' ? b.preparedPaise + b.stats.eligiblePaise - a.preparedPaise - a.stats.eligiblePaise : 0);

  return <AdminFrame section={view} day={day}>
    <div className={styles.heading}><div>
      <h1>{adminSections[view].label}</h1>
      <p className={styles.muted}>{view === 'payouts' ? 'Settle verified customer payments for completed prints, shop by shop.'
        : view === 'subscriptions' ? 'Track shop plans, renewals and subscription receipts.'
        : 'See order activity and the latest check-in from each shop’s app.'}</p>
    </div><CreateAdminShop today={today} /></div>
    <dl className={styles.stats}>
      {view === 'payouts' ? <>
        <Metric label="Ready for report day" value={money(total(s => s.stats.dayEligiblePaise))} detail={`${total(s => s.stats.dayEligibleCount)} eligible orders paid on ${formatDay(day)}`} />
        <Metric label="Prepared payouts" value={money(total(s => s.preparedPaise))} detail="Open batches awaiting transfer records" />
        <Metric label="Gross collections · last 24h" value={money(total(s => s.stats.rollingPaise))} detail="Verified customer payments, before refunds" />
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
    {view === 'payouts' && reviewCount > 0 && <p className={styles.callout}>{reviewCount} older payment {reviewCount === 1 ? 'record needs' : 'records need'} verification. Open a shop’s finance page to check them with Cashfree.</p>}
    <section className={styles.panel}>
      <div className={styles.panelHeading}><div>
        <h2>{view === 'payouts' ? 'Shop payout register' : view === 'subscriptions' ? 'Renewal register' : 'Shop directory'}</h2>
        <p className={`${styles.muted} ${styles.small}`}>{view === 'payouts'
          ? 'Defaults to yesterday in IST. Older unpaid prints have their own balance. Send the transfer before marking a payout as paid.'
          : view === 'subscriptions' ? 'Manage plan dates and record software payments when received.' : 'Open a shop for its orders, device, QR and settings.'}</p>
      </div>
      <form className={styles.controls} key={view + day + search + filter}>
        <input type="hidden" name="view" value={view} />
        {view === 'payouts' ? <label>Report day (IST)<input type="date" name="day" defaultValue={day} max={maxDay} required /></label> : <input type="hidden" name="day" value={day} />}
        <label>Search shops<input type="search" name="q" defaultValue={search} placeholder="Name or owner" /></label>
        <label>Show<select name="filter" defaultValue={filter}>
          <option value="">All shops</option>
          {view === 'payouts' ? <><option value="action">Needs action</option><option value="paid">Paid for report day</option></> : view === 'subscriptions'
            ? <option value="due">Overdue or due soon</option> :
            <><option value="ACTIVE">Active</option><option value="DRAFT">Draft</option><option value="SUSPENDED">Suspended</option></>}
        </select></label>
        <button className={styles.button}>Apply filters</button>
      </form></div>
      {sorted.length === 0 ? <p className={styles.empty}>No shops match these filters.</p> : view === 'shops' ?
        <ul className={styles.shopGrid} aria-label="Shop directory">
          {sorted.map(shop => <ShopCard key={shop.id} shop={shop} day={day} />)}
        </ul> :
        <div className={styles.tableWrap} role="region" aria-label="Shop records" tabIndex={0}>
          <table className={`${styles.table} ${styles.directory}`}>
            <thead><tr>
              <th scope="col">Shop</th>
              {(view === 'payouts' ? ['Gross on report day', 'Gross last 24h', 'Ready for report day', 'Earlier unpaid', 'Settlements', 'Paid & WhatsApp'] :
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
                  <td>{money(shop.stats.dayPaise)}<small>{shop.stats.dayOrders} {shop.stats.dayOrders === 1 ? 'paid order' : 'paid orders'}</small></td>
                  <td>{money(shop.stats.rollingPaise)}</td>
                  <td className={styles.amount}>{money(shop.stats.dayEligiblePaise)}<small>{shop.stats.dayEligibleCount} eligible orders</small></td>
                  <td>{money(shop.stats.eligiblePaise - shop.stats.dayEligiblePaise)}<small>{shop.stats.eligibleCount - shop.stats.dayEligibleCount} eligible orders</small></td>
                  <td>
                    {shop.settlements.length ? <div className={styles.stack}>
                      {shop.settlements.map(batch => <div key={batch.id} id={`payout-${batch.id}`} className={styles.payoutBatch}>
                        <div><Badge tone={batch.status === 'PAID' ? 'ok' : 'warn'}>{batch.status === 'PAID' ? 'Paid' : 'Prepared'}</Badge> <strong>{money(batch.amountPaise)}</strong></div>
                        <small>{batch._count.items} print orders · through {formatIndiaDay(batch.throughDate)}</small>
                        {batch.transferredAt && <small>Sent {formatIndiaDay(batch.transferredAt)} · {batch.transferReference}</small>}
                      </div>)}
                    </div> : '—'}
                  </td>
                  <td><PayoutRegisterAction shopId={shop.id} shopName={shop.name} number={shop.payoutPhone}
                    prepared={shop.settlements.find(batch => batch.status === 'PREPARED')}
                    paid={shop.settlements.filter(batch => batch.status === 'PAID')}
                    hasEligibleOrders={shop.stats.dayEligibleCount > 0} phoneHref={finance + '&contact=1#payout-contact'} today={today} /></td>
                </> : <>
                  <td>{formatDay(shop.onboarded)}</td><td>{shop.plan ? SHOP_PLANS[shop.plan].label : 'Unassigned'}
                    {shop.plan && <small>{money(SHOP_PLANS[shop.plan].amountPaise)}</small>}</td>
                  <td>{shop.due ? formatDay(shop.due) : '—'}</td>
                  <td><Badge tone={shop.due && shop.due <= today ? 'warn' : shop.billingState === 'Lifetime paid' ? 'ok' : undefined}>{shop.billingState}</Badge></td>
                </>}
                <td><div className={styles.stack}>
                  {view === 'payouts' && shop.stats.dayEligibleCount > 0 && !shop.preparedPaise &&
                    <AdminFinanceForm shopId={shop.id} payload={{ action: 'preparePayout', day, scope: 'day' }} label="Prepare payout" primary />}
                  <Link className={styles.button} href={finance + (view === 'subscriptions' ? '#billing' : '#payouts')}>
                    {view === 'subscriptions' ? 'Manage plan' : 'Review payout'}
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
  </AdminFrame>;
}
