import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { getPlatformAdmin } from '@/lib/admin-session';
import { agentIsOnline } from '@/lib/agent-presence';
import { prisma } from '@/lib/prisma';
import { indiaDay, money, SHOP_PLANS } from '@/lib/shop-finance';
import { trialState } from '@/lib/shop-trial';
import { decryptTrialPayout } from '@/lib/trial-payout';
import AdminFinanceForm from '@/components/AdminFinanceForm';
import { AdminFrame, adminSectionHref, Badge, formatIndiaTime } from '@/components/AdminFinanceShared';
import styles from '@/components/admin-finance.module.css';

export const dynamic = 'force-dynamic';

function remainingTime(endsAt: Date, now: Date) {
  const hours = Math.ceil((+endsAt - +now) / 3_600_000);
  const days = Math.floor(hours / 24);
  const remainder = hours % 24;
  return [days ? `${days}d` : '', remainder ? `${remainder}h` : ''].filter(Boolean).join(' ');
}

export default async function ManageTrialPage({ params, searchParams }: {
  params: Promise<{ shopId: string }>;
  searchParams: Promise<{ day?: string }>;
}) {
  if (!await getPlatformAdmin()) redirect('/admin/sign-in');
  const { shopId } = await params;
  const now = new Date();
  const today = indiaDay(now);
  const day = (await searchParams).day;
  const trial = await prisma.shopTrial.findUnique({ where: { shopId }, select: {
    phone: true, email: true, startedAt: true, endsAt: true, convertedAt: true, payoutDetails: true, activationHash: true,
    shop: { select: {
      name: true, slug: true, address: true, status: true, isTestShop: true, billingPlan: true,
      agents: { select: { status: true, lastSeenAt: true }, orderBy: { lastSeenAt: 'desc' } },
      _count: { select: { orders: true } },
      user: { select: { username: true } },
    } },
  } });
  if (!trial) notFound();
  const { shop } = trial;
  const state = trialState(trial, now);
  const payout = trial.payoutDetails ? decryptTrialPayout(trial.payoutDetails, trial.activationHash) : null;
  const lastSeen = shop.agents[0]?.lastSeenAt;
  const online = shop.agents.some(agent => agentIsOnline(agent, +now));
  const base = `/admin/shops/${shopId}`;
  const source = { ...(day ? { day } : {}), section: 'trials' };

  return <AdminFrame section="trials" day={day}>
    <Link className={`${styles.link} ${styles.breadcrumb}`} href={adminSectionHref('trials', day)}>← Free trials</Link>
    <div className={styles.heading}>
      <div><h1>{shop.name} {shop.isTestShop && <Badge>Test shop</Badge>}</h1><p className={styles.muted}>Trial shop details</p></div>
      <Link className={styles.button} href={{ pathname: base, query: source }}>Shop settings &amp; QR</Link>
    </div>

    <section className={styles.panel} aria-labelledby="trial-details">
      <div className={styles.panelHeading}><h2 id="trial-details">Shop and trial</h2></div>
      <div className={styles.formBody}>
        <dl className={styles.keyValues}>
          <div><dt>Mobile number</dt><dd><a className={styles.link} href={`tel:${trial.phone}`}>{trial.phone}</a></dd></div>
          <div><dt>Email</dt><dd>{trial.email ? <a className={styles.link} href={`mailto:${trial.email}`}>{trial.email}</a> : 'Not provided'}</dd></div>
          <div><dt>Registered (IST)</dt><dd>{formatIndiaTime(trial.startedAt)}</dd></div>
          <div><dt>Trial ends (IST)</dt><dd>{formatIndiaTime(trial.endsAt)}</dd></div>
          <div><dt>Trial status</dt><dd><Badge tone={state === 'expired' ? 'warn' : 'ok'}>
            {state === 'active' ? `${remainingTime(trial.endsAt, now)} left` : state === 'expired' ? 'Expired' : 'Converted'}
          </Badge></dd></div>
          {trial.convertedAt && <div><dt>Onboarded (IST)</dt><dd>{formatIndiaTime(trial.convertedAt)}</dd></div>}
          <div><dt>Shop status</dt><dd>{shop.status === 'ACTIVE' ? 'Active' : shop.status === 'SUSPENDED' ? 'Suspended' : 'Draft'}</dd></div>
          <div><dt>Windows agent</dt><dd>{online ? 'Online' : lastSeen ? 'Offline' : 'Unpaired'}</dd></div>
          <div><dt>Last seen (IST)</dt><dd>{formatIndiaTime(lastSeen ?? null)}</dd></div>
          <div><dt>Orders</dt><dd>{shop._count.orders}</dd></div>
          <div><dt>Customer print page</dt><dd><Link href={`/s/${shop.slug}`} className={styles.link}>Open print page</Link></dd></div>
          {shop.address && <div><dt>Address</dt><dd>{shop.address}</dd></div>}
          {shop.user && <div><dt>Owner username</dt><dd>{shop.user.username}</dd></div>}
        </dl>
      </div>
    </section>

    <section className={styles.panel} aria-labelledby="trial-payout">
      <div className={styles.panelHeading}><h2 id="trial-payout">Payout details</h2></div>
      <div className={styles.formBody}>
        {payout ? <dl className={styles.keyValues}>
          {payout.method === 'upi' ? <div><dt>UPI ID</dt><dd><code>{payout.upiId}</code></dd></div> : <>
            <div><dt>Account holder</dt><dd>{payout.accountHolder}</dd></div>
            <div><dt>Account number</dt><dd><code>{payout.accountNumber}</code></dd></div>
            <div><dt>IFSC</dt><dd><code>{payout.ifsc}</code></dd></div>
          </>}
        </dl> : <p className={styles.muted}>{trial.payoutDetails ? 'Payout details could not be loaded.' : 'No payout details on file.'}</p>}
      </div>
    </section>

    <section className={styles.panel} aria-labelledby="trial-onboarding">
      <div className={styles.panelHeading}><h2 id="trial-onboarding">Client onboarding</h2></div>
      <div className={`${styles.formBody} ${styles.stack}`}>
        {trial.convertedAt ? <div className={styles.controls}>
          <Link className={styles.primary} href={adminSectionHref('shops', day)}>Open Shops &amp; activity</Link>
          <Link className={styles.button} href={`${base}/finance#owner-login`}>Manage owner login</Link>
        </div> : <>
          <p className={styles.muted}>{shop.user
            ? <>Enter the first plan payment you received. Onboarding activates the plan; the owner keeps their Shop ID <code>{shop.user.username}</code> and password.</>
            : 'Enter the first plan payment you received. Onboarding activates the plan and gives you a shop login to share.'}</p>
          <AdminFinanceForm shopId={shopId} payload={{ action: 'convertTrial', expectedOwner: shop.user?.username ?? '' }} label="Onboard as client" primary>
            <label>Plan<select name="plan" defaultValue={shop.billingPlan ?? 'MONTHLY'}>
              {Object.entries(SHOP_PLANS).map(([id, option]) => <option key={id} value={id}>{option.label} · {money(option.amountPaise)}</option>)}
            </select></label>
            <label>Payment reference<input name="reference" required minLength={3} maxLength={120} /></label>
            <label>Date received (IST)<input type="date" name="date" defaultValue={today} max={today} required /></label>
          </AdminFinanceForm>
        </>}
      </div>
    </section>
  </AdminFrame>;
}
