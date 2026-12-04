import Link from 'next/link';
import { prisma } from '@/lib/prisma';
import { agentIsOnline } from '@/lib/agent-presence';
import { SHOP_TRIAL_HOURS, SHOP_TRIAL_PRINT_LIMIT, trialState } from '@/lib/shop-trial';
import { AdminFrame, adminSectionHref, Badge, formatIndiaTime, Metric } from './AdminFinanceShared';
import styles from './admin-finance.module.css';

const HOUR_MS = 3_600_000;

const trialStatuses = {
  active: { label: 'Active', tone: 'ok' },
  expired: { label: 'Expired', tone: 'warn' },
  converted: { label: 'Converted', tone: 'ok' },
} as const;

export default async function AdminTrials({ day, now, search, filter }: {
  day: string; now: Date; search: string; filter: string;
}) {
  const trials = await prisma.shopTrial.findMany({
    orderBy: { startedAt: 'desc' },
    select: {
      phone: true, email: true, startedAt: true, endsAt: true, convertedAt: true,
      shop: { select: {
        id: true, name: true, slug: true, address: true, status: true, isTestShop: true,
        agents: { select: { status: true, lastSeenAt: true }, orderBy: { lastSeenAt: 'desc' } },
        _count: { select: { orders: true } },
      } },
    },
  });
  const rows = trials.map(trial => ({ ...trial, state: trialState(trial, now)! }));
  const active = rows.filter(trial => trial.state === 'active');
  const endingSoon = active.filter(trial => +trial.endsAt - +now <= 6 * HOUR_MS).length;
  const query = search.trim().toLowerCase();
  const stateFilter = Object.hasOwn(trialStatuses, filter) ? filter : '';
  const visible = rows.filter(({ shop, phone, email, state }) => (stateFilter ? state === stateFilter : state !== 'converted') &&
    (!query || [shop.name, shop.slug, phone, email].some(value => value?.toLowerCase().includes(query))));

  return <AdminFrame section="trials" day={day}>
    <header className={styles.heading}><div>
      <h1>Free trials</h1>
      <p className={styles.muted}>Track shop sign-ups, trial expiry and paid plan conversions.</p>
    </div></header>
    <dl className={styles.stats}>
      <Metric label="Active trials" value={active.length} detail={`${SHOP_TRIAL_HOURS}-hour trial · ${SHOP_TRIAL_PRINT_LIMIT} prints`} />
      <Metric label="Ending within 6 hours" value={endingSoon} detail="Active trials approaching expiry" />
      <Metric label="Expired" value={rows.filter(trial => trial.state === 'expired').length} detail="Trial period ended" />
      <Metric label="Converted" value={rows.filter(trial => trial.state === 'converted').length} detail="First plan payment recorded" />
    </dl>
    <section className={styles.panel}>
      <div className={styles.panelHeading}>
        <div><h2>Trial shops</h2><p className={styles.muted}>All times in IST</p></div>
        <form className={styles.controls} key={search + stateFilter}>
          <input type="hidden" name="view" value="trials" />
          <input type="hidden" name="day" value={day} />
          <label>Search trials<input type="search" name="q" defaultValue={search} placeholder="Shop, phone or email" /></label>
          <label>Status<select name="filter" defaultValue={stateFilter}>
            <option value="">Active and expired</option>
            {Object.entries(trialStatuses).map(([value, { label }]) => <option key={value} value={value}>{label}</option>)}
          </select></label>
          <button className={styles.button}>Apply filters</button>
          {(search || stateFilter) && <Link className={styles.button} href={adminSectionHref('trials', day)}>Clear</Link>}
        </form>
      </div>
      {visible.length === 0 ? <p className={styles.empty}>{rows.length ? 'No trials match this view.' : 'No shops have started a free trial yet.'}</p> :
        <div className={styles.tableWrap} role="region" aria-label="Trial shops" tabIndex={0}>
          <table className={`${styles.table} ${styles.directory}`}>
            <thead><tr>
              {['Shop', 'Trial status', 'Started', 'Ends', 'Shop app', 'Orders', 'Manage'].map(label => <th key={label} scope="col">{label}</th>)}
            </tr></thead>
            <tbody>{visible.map(({ shop, phone, email, state, startedAt, endsAt, convertedAt }) => {
              const base = `/admin/shops/${shop.id}`;
              const source = `day=${day}&section=trials`;
              const lastSeen = shop.agents[0]?.lastSeenAt;
              const online = shop.agents.some(agent => agentIsOnline(agent, +now));
              const status = trialStatuses[state];
              const hoursLeft = Math.ceil((+endsAt - +now) / HOUR_MS);
              return <tr key={shop.id}>
                <td className={styles.shopCell}><Link className={styles.link} href={`${base}?${source}`}>{shop.name}</Link>
                  {shop.isTestShop && <> <Badge>Test</Badge></>}
                  <small>{phone}</small>
                  {email && <small>{email}</small>}
                  {shop.address && <small>{shop.address}</small>}
                </td>
                <td><Badge tone={status.tone}>{status.label}</Badge>
                  {convertedAt && <small>{formatIndiaTime(convertedAt)}</small>}
                  {shop.status === 'SUSPENDED' && <small>Shop suspended</small>}
                </td>
                <td>{formatIndiaTime(startedAt)}</td>
                <td>{formatIndiaTime(endsAt)}
                  {state === 'active' && <small>{hoursLeft > 48 ? `${Math.ceil(hoursLeft / 24)} days` : `${hoursLeft} ${hoursLeft === 1 ? 'hour' : 'hours'}`} left</small>}
                </td>
                <td><Badge tone={online ? 'ok' : undefined}>{online ? 'Online' : lastSeen ? 'Offline' : 'Unpaired'}</Badge>
                  {lastSeen && <small>{formatIndiaTime(lastSeen)}</small>}
                </td>
                <td>{shop._count.orders}</td>
                <td><Link className={styles.button} href={`${base}/trial?day=${day}`}>Manage</Link></td>
              </tr>;
            })}</tbody>
          </table>
        </div>}
    </section>
  </AdminFrame>;
}
