import Link from 'next/link';
import { prisma } from '@/lib/prisma';
import { activeSalesPlan, salesShopSelect, salesTotals } from '@/lib/salesmen';
import { money, SHOP_PLANS } from '@/lib/shop-finance';
import { NewSalesLogin, SalesAccess, SalesAssignments } from './SalesSetup';
import AdminSalesmenForm from './AdminSalesmenForm';
import { Badge, formatIndiaDay, Metric } from './AdminFinanceShared';
import styles from './admin-finance.module.css';

function salesLabel(person: { id: string; name: string; phone: string | null; login: { username: string } | null }) {
  const identifier = person.login ? '@' + person.login.username : person.phone || person.id.slice(0, 8);
  return person.name ? person.name + ' · ' + identifier : identifier;
}

export default async function AdminSalesmen({ now }: { now: Date }) {
  const [salesmen, shops] = await Promise.all([
    prisma.salesperson.findMany({
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      include: { login: { select: { username: true, version: true } }, commissions: {
        orderBy: { recordedAt: 'desc' },
        select: { shopId: true, amountPaise: true, recordedAt: true, reference: true, shop: { select: { name: true, slug: true } } },
      } },
    }),
    prisma.shop.findMany({
      orderBy: { name: 'asc' },
      select: { ...salesShopSelect(now), salesAssignment: { select: { salespersonId: true } } },
    }),
  ]);
  const shopsBySalesman = new Map<string, typeof shops>();
  for (const shop of shops) {
    if (!shop.salesAssignment) continue;
    const id = shop.salesAssignment.salespersonId;
    const current = shopsBySalesman.get(id);
    if (current) current.push(shop);
    else shopsBySalesman.set(id, [shop]);
  }
  const groups = salesmen.map(person => {
    const connected = (shopsBySalesman.get(person.id) ?? []).map(shop => ({ ...shop, activePlan: activeSalesPlan(shop) }));
    return { person, connected, ...salesTotals(connected, person) };
  });

  return <>
    <header className={styles.heading}><div>
      <h1>Salesmen</h1>
      <p className={styles.muted}>Track referred shops, paid subscriptions and sales commissions.</p>
    </div>
      <div className={styles.rowActions}>
        <Link href="/sales" className={styles.button} target="_blank" rel="noopener">Sales dashboard ↗</Link>
        <NewSalesLogin />
      </div>
    </header>
    <dl className={styles.stats}>
      <Metric label="Salesmen" value={salesmen.length} detail="Salespeople on record" />
      <Metric label="Assigned shops" value={shops.filter(shop => shop.salesAssignment).length} detail="Shops linked to a salesperson" />
      <Metric label="Active paid shops" value={groups.reduce((sum, group) => sum + group.active.length, 0)} detail="Assigned shops with a current paid subscription" />
      <Metric label="Commission due now" value={money(groups.reduce((sum, group) => sum + group.pendingPaise, 0))} detail="One payment per eligible shop" />
    </dl>
    {salesmen.length > 0 && shops.length > 0 && <SalesAssignments
      people={salesmen.map(p => ({ id: p.id, label: salesLabel(p) }))}
      shops={shops.map(shop => ({ id: shop.id, name: shop.name, slug: shop.slug, shopCode: shop.user?.username ?? shop.slug,
        owner: shop.salesAssignment?.salespersonId ?? '', paid: !!shop.salesCommission }))} />}

    {groups.map(({ person, connected, active, pendingPaise, paidPaise }) => <section className={styles.panel} key={person.id}>
      <div className={styles.panelHeading}>
        <div><h2>{salesLabel(person)}</h2>
          <p className={styles.muted}>{person.login && person.phone ? person.phone : !person.name || !person.phone ? 'Profile incomplete' : 'Login disabled'}</p>
          <p className={styles.muted}>{connected.length} assigned · {active.length} active paid · {money(person.commissionPaise)} per shop</p>
        </div>
        <div><strong>{money(pendingPaise)} due</strong><small> · {money(paidPaise)} recorded paid</small></div>
      </div>
      <div className={styles.formBody}>
        <SalesAccess id={person.id} name={person.name} phone={person.phone} login={person.login} />
        <details>
          <summary>Manage commission</summary>
          <AdminSalesmenForm key={person.commissionPaise} action="commission" label="Save commission">
            <input type="hidden" name="salespersonId" value={person.id} />
            <label>Commission per shop (₹)<input name="commission" type="number" min="0" step="0.01" max="21474836.47" defaultValue={person.commissionPaise / 100} required /></label>
          </AdminSalesmenForm>
        </details>
      </div>

      {connected.length ? <div className={styles.tableWrap}><table className={styles.table} aria-label={`Shops assigned to ${salesLabel(person)}`}>
        <thead><tr><th scope="col">Shop</th><th scope="col">Subscription</th><th scope="col">Commission</th></tr></thead>
        <tbody>{connected.map(shop => <tr key={shop.id}>
          <td><Link className={styles.link} href={`/admin/shops/${shop.id}`}>{shop.name}</Link><small>Shop ID · {shop.user?.username ?? shop.slug}</small>{shop.isTestShop && <small>Test shop</small>}</td>
          <td>{shop.activePlan ? <Badge tone="ok">Active · {SHOP_PLANS[shop.activePlan].label}</Badge> : <Badge>Inactive</Badge>}</td>
          <td>{shop.salesCommission ? <Badge tone="ok">{shop.salesCommission.salespersonId === person.id ? money(shop.salesCommission.amountPaise) + ' paid' : 'Paid before reassignment'}</Badge> : shop.activePlan && person.commissionPaise > 0
            ? <details><summary>{money(person.commissionPaise)} due</summary>
              <AdminSalesmenForm action="record" label="Record as paid">
                <input type="hidden" name="salespersonId" value={person.id} />
                <input type="hidden" name="shopId" value={shop.id} />
                <input type="hidden" name="expectedPaise" value={person.commissionPaise} />
                <label>Transfer reference / UTR<input name="reference" minLength={3} maxLength={120} required /></label>
              </AdminSalesmenForm>
            </details> : '—'}</td>
        </tr>)}</tbody>
      </table></div> : <p className={styles.empty}>No shops assigned yet.</p>}

      {person.commissions.length > 0 && <details className={styles.formBody}>
        <summary>Commission payment history</summary>
        <div className={styles.tableWrap}><table className={styles.table}>
          <thead><tr><th scope="col">Shop</th><th scope="col">Paid amount</th><th scope="col">Reference</th><th scope="col">Recorded (IST)</th></tr></thead>
          <tbody>{person.commissions.map(payment => <tr key={payment.shopId}>
            <td>{payment.shop.name}</td><td>{money(payment.amountPaise)}</td><td>{payment.reference}</td><td>{formatIndiaDay(payment.recordedAt)}</td>
          </tr>)}</tbody>
        </table></div>
      </details>}
    </section>)}
  </>;
}
