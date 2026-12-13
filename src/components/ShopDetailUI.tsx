'use client';

import { useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, Store, Cpu, Calendar, FileText, QrCode, Settings, AlertCircle, ToggleLeft, ToggleRight, CheckCircle } from 'lucide-react';
import ShopQrPoster from './ShopQrPoster';
import AdminOwnerLogin from './AdminOwnerLogin';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { adminShopSettings, type AdminShopSettings } from '@/lib/admin-shop-settings';
import { parsePagePrice } from '@/lib/print-pricing';
import { billingState, SHOP_PLANS } from '@/lib/shop-finance';
import type { Agent, Shop, ShopPricingTier } from '@prisma/client';
import type { adminShopStats } from '@/lib/admin-shop-stats';
import { adminSectionHref } from './AdminFinanceShared';
import styles from './shop-detail.module.css';

type ShopInfo = Shop & {
  agents: Pick<Agent, 'status' | 'lastSeenAt' | 'selectedPrinter'>[];
  user: { username: string } | null;
  pricingTiers: ShopPricingTier[];
  _count: { orders: number };
};
type ShopStats = Awaited<ReturnType<typeof adminShopStats>>;

// ─── Helpers ────────────────────────────────────────────────────────────────

function fmtCurrency(n: number) {
  return `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function formatDate(d: string | Date) {
  return new Date(d).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' });
}

function formatDateTime(d: string | Date) {
  return new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

const STATUS_LABELS: Record<string, { label: string; color: string; bg: string }> = {
  DRAFT:             { label: 'Draft', color: '#6B7280', bg: '#F3F4F6' },
  AWAITING_PAYMENT:  { label: 'Awaiting Payment', color: '#92400E', bg: '#FEF3C7' },
  PAID_QUEUED:       { label: 'Queued', color: '#1D4ED8', bg: '#DBEAFE' },
  PRINTING:          { label: 'Printing', color: '#7C3AED', bg: '#EDE9FE' },
  PRINTED:           { label: 'Printed', color: '#15803D', bg: '#DCFCE7' },
  SIMULATED_PRINTED: { label: 'Simulated', color: '#6B7280', bg: '#F3F4F6' },
  NEEDS_ATTENTION:   { label: 'Needs Attention', color: '#DC2626', bg: '#FEE2E2' },
  CANCELLED:         { label: 'Cancelled', color: '#DC2626', bg: '#FEE2E2' },
  EXPIRED:           { label: 'Expired', color: '#6B7280', bg: '#F3F4F6' },
};

// ─── Sub-components ─────────────────────────────────────────────────────────

function InfoRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 0', borderBottom: '1px solid #F3F0E8' }}>
      <span style={{ fontSize: 13, color: '#6B6860' }}>{label}</span>
      <span style={{ fontSize: 13, fontWeight: 600, color: '#1A1915' }}>{value}</span>
    </div>
  );
}

function MiniStatCard({ label, value, sub, accent }: { label: string; value: string; sub?: string; accent?: string }) {
  return (
    <div style={{ background: '#FFFFFF', border: '1px solid #E8E5DE', borderRadius: 12, padding: '16px 18px' }}>
      <div style={{ fontSize: 11, color: '#9CA3AF', marginBottom: 4, textTransform: 'uppercase', letterSpacing: '0.05em', fontWeight: 600 }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 800, color: accent || '#1A1915', lineHeight: 1 }}>{value}</div>
      {sub && <div style={{ fontSize: 11, color: '#9CA3AF', marginTop: 4 }}>{sub}</div>}
    </div>
  );
}

function OrderStatusBadge({ status }: { status: string }) {
  const s = STATUS_LABELS[status] || { label: status, color: '#6B7280', bg: '#F3F4F6' };
  return (
    <span style={{ fontSize: 11, fontWeight: 600, padding: '2px 8px', borderRadius: 20, background: s.bg, color: s.color }}>
      {s.label}
    </span>
  );
}

function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled: boolean }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 0' }}>
      <span style={{ fontSize: 14, color: '#1A1915' }}>{label}</span>
      <button
        type="button"
        role="switch"
        aria-label={label}
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        style={{ background: 'none', border: 'none', cursor: disabled ? 'default' : 'pointer', color: checked ? '#D97706' : '#D1D5DB', padding: 0 }}
      >
        {checked ? <ToggleRight size={28} /> : <ToggleLeft size={28} />}
      </button>
    </div>
  );
}


// ─── Settings Panel ───────────────────────────────────────────────────────────

function SettingsPanel({ shop }: { shop: ShopInfo }) {
  const router = useRouter();
  const [savedSettings, setSavedSettings] = useState(() => adminShopSettings(shop));
  const [bw, setBw] = useState(String(savedSettings.bwPricePerPage));
  const [color, setColor] = useState(String(savedSettings.colorPricePerPage));
  const [autoPrint, setAutoPrint] = useState(savedSettings.autoPrintEnabled);
  const [simulation, setSimulation] = useState(savedSettings.simulationEnabled);
  const [isTest, setIsTest] = useState(savedSettings.isTestShop);
  const [status, setStatus] = useState(savedSettings.status);
  const submitting = useRef(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting.current) return;
    setSaved(false);
    setError('');
    const body: Partial<AdminShopSettings> = {};
    for (const [key, text, label] of [['bwPricePerPage', bw, 'black and white'], ['colorPricePerPage', color, 'colour']] as const) {
      if (text.trim() === String(savedSettings[key])) continue;
      const value = parsePagePrice(text);
      if (value === null || value <= 0) {
        setError(`Enter a ${label} price greater than ₹0 with up to two decimal places.`);
        event.currentTarget.querySelector<HTMLInputElement>(`[name="${key}"]`)?.focus();
        return;
      }
      if (value !== savedSettings[key]) body[key] = value;
    }
    if (autoPrint !== savedSettings.autoPrintEnabled) body.autoPrintEnabled = autoPrint;
    if (simulation !== savedSettings.simulationEnabled) body.simulationEnabled = simulation;
    if (isTest !== savedSettings.isTestShop) body.isTestShop = isTest;
    if (status !== savedSettings.status) body.status = status;
    if (!Object.keys(body).length) return;

    submitting.current = true;
    setSaving(true);
    try {
      const res = await fetch(`/api/admin/shops/${shop.id}/settings`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Could not save shop settings.');
      const settings: AdminShopSettings = data.settings;
      setSavedSettings(settings);
      setBw(String(settings.bwPricePerPage));
      setColor(String(settings.colorPricePerPage));
      setAutoPrint(settings.autoPrintEnabled);
      setSimulation(settings.simulationEnabled);
      setIsTest(settings.isTestShop);
      setStatus(settings.status);
      setSaved(true);
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save shop settings.');
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  };

  return (
    <form onSubmit={save} onChange={() => setSaved(false)} style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
      {/* Pricing */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14, marginBottom: 16 }}>
        <div className={styles.field}>
          <label className={styles.label} htmlFor="admin-bw-price">BW Price / Page (₹)</label>
          <input className={styles.input} id="admin-bw-price" name="bwPricePerPage" inputMode="decimal" value={bw} disabled={saving} onChange={(e) => setBw(e.target.value)} />
        </div>
        <div className={styles.field}>
          <label className={styles.label} htmlFor="admin-color-price">Color Price / Page (₹)</label>
          <input className={styles.input} id="admin-color-price" name="colorPricePerPage" inputMode="decimal" value={color} disabled={saving} onChange={(e) => setColor(e.target.value)} />
        </div>
      </div>
      <div style={{ marginBottom: 8 }}>
        <label className={styles.label} htmlFor="admin-shop-status" style={{ display: 'block', marginBottom: 6 }}>Shop Status</label>
        <select className={styles.input} id="admin-shop-status" value={status} disabled={saving} onChange={(e) => setStatus(e.target.value as ShopInfo['status'])} style={{ width: '100%' }}>
          <option value="ACTIVE">ACTIVE</option>
          <option value="SUSPENDED">SUSPENDED</option>
          <option value="DRAFT">DRAFT</option>
        </select>
      </div>
      <div style={{ borderTop: '1px solid #F3F0E8', marginTop: 8 }}>
        <Toggle checked={autoPrint} onChange={value => { setAutoPrint(value); setSaved(false); }} label="Auto-Print Enabled" disabled={saving} />
        <Toggle checked={isTest} onChange={value => { setIsTest(value); if (!value) setSimulation(false); setSaved(false); }} label="Test Shop" disabled={saving} />
        <Toggle checked={simulation} onChange={value => { setSimulation(value); setSaved(false); }} label="Simulation Mode" disabled={saving || !isTest} />
      </div>
      {error && <div role="alert" style={{ color: '#DC2626', fontSize: 12, display: 'flex', gap: 5, alignItems: 'center', marginTop: 8 }}><AlertCircle size={12} />{error}</div>}
      <button className={styles.primaryButton} type="submit" disabled={saving} style={{ marginTop: 14, alignSelf: 'flex-start', display: 'flex', alignItems: 'center', gap: 6 }}>
        {saving ? 'Saving...' : saved ? <><CheckCircle size={13} /> Saved!</> : 'Save Settings'}
      </button>
    </form>
  );
}

// ─── Main Component ──────────────────────────────────────────────────────────

export default function ShopDetailUI({ shop, stats, recentOrders, day, online, section, trial }: {
  shop: ShopInfo; stats: Omit<ShopStats, 'recentOrders'>; recentOrders: ShopStats['recentOrders']; day: string; online: boolean;
  section: 'shops' | 'trials'; trial: { state: 'active' | 'expired' | 'converted'; endsAt: Date } | null;
}) {
  const plan = shop.billingPlan;
  const due = shop.billingDueAt ? new Date(shop.billingDueAt) : null;
  const agent = shop.agents[0];
  const statusStyle = shop.status === 'ACTIVE' ? styles.badgeGreen
    : shop.status === 'SUSPENDED' ? styles.badgeRed : styles.badgeNeutral;

  return (
    <div className={styles.root}>
      <Link href={adminSectionHref(section, day)} className={styles.secondaryButton} style={{ marginBottom: 14 }}>
        <ArrowLeft size={13} /> {section === 'trials' ? 'Free trials' : 'All shops'}
      </Link>
      <div>
        {/* Page header */}
        <div style={{ marginBottom: 28 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <h1 style={{ fontSize: '1.6rem', fontWeight: 800, color: '#1A1915' }}>{shop.name}</h1>
            <span className={`${styles.badge} ${statusStyle}`}>{shop.status}</span>
            {shop.isTestShop && <span className={`${styles.badge} ${styles.badgeOrange}`}>TEST</span>}
          </div>
          <p style={{ fontSize: 13, color: '#9CA3AF', fontFamily: 'monospace', marginTop: 4 }}>
            https://www.scanitprintit.in/s/{shop.slug}
          </p>
        </div>

        {/* Stats grid */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))', gap: 14, marginBottom: 28 }}>
          <MiniStatCard label="Today Orders" value={String(stats.today.orders)} sub={fmtCurrency(stats.today.revenue)} />
          <MiniStatCard label="This Month" value={String(stats.month.orders)} sub={fmtCurrency(stats.month.revenue)} />
          <MiniStatCard label="All-Time Orders" value={String(stats.allTime.orders)} sub={fmtCurrency(stats.allTime.revenue)} accent="#15803D" />
          <MiniStatCard label="Total Pages" value={String(stats.allTime.pages)} sub={`BW: ${stats.bwOrders} · Color: ${stats.colorOrders}`} />
        </div>

        <div className={styles.twoColumns} style={{ marginBottom: 18 }}>
          {/* Overview */}
          <div className={styles.card}>
            <div className={styles.cardTitle}><Store size={15} color="#D97706" /> Shop Overview</div>
            <InfoRow label="Owner" value={shop.user?.username || '—'} />
            <InfoRow label="Onboarded" value={formatDate(shop.createdAt)} />
            <InfoRow label="Total Orders" value={shop._count?.orders ?? 0} />
            <InfoRow label="Auto-Print" value={shop.autoPrintEnabled ? '✅ Enabled' : '❌ Disabled'} />
            <InfoRow label="Simulation" value={shop.simulationEnabled ? '🔬 On' : 'Off'} />
          </div>

          <div className={styles.card}>
            <div className={styles.cardTitle}><Calendar size={15} color="#D97706" /> {section === 'trials' ? 'Trial & subscription' : 'Subscription'}</div>
            {section === 'trials' && trial && <>
              <InfoRow label="Trial status" value={trial.state === 'active' ? 'Active' : trial.state === 'expired' ? 'Expired' : 'Converted'} />
              <InfoRow label="Trial ends (IST)" value={formatDateTime(trial.endsAt)} />
            </>}
            <InfoRow label="Plan" value={plan ? SHOP_PLANS[plan].label : 'Unassigned'} />
            <InfoRow label="Billing status" value={billingState(plan, due)} />
            <InfoRow label="Next payment" value={due ? formatDate(due) : '—'} />
            <Link href={`/admin/shops/${shop.id}/finance?day=${day}&section=${section === 'trials' ? 'trials' : 'subscriptions'}#billing`}
              className={styles.secondaryButton} style={{ marginTop: 12 }}>Manage finance</Link>
          </div>
        </div>

        <div className={styles.twoColumns} style={{ marginBottom: 18 }}>
          {/* Agent */}
          <div className={styles.card}>
            <div className={styles.cardTitle}><Cpu size={15} color="#D97706" /> Shop app</div>
            {agent ? (
              <>
                <InfoRow
                  label="Status"
                  value={
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: online ? '#15803D' : '#6B7280', fontWeight: 700 }}>
                      <span style={{ width: 8, height: 8, borderRadius: '50%', background: online ? '#22C55E' : '#D1D5DB', display: 'inline-block' }} />
                      {online ? 'Online' : 'Offline'}
                    </span>
                  }
                />
                <InfoRow label="Reported printer" value={agent.selectedPrinter || '—'} />
                <InfoRow label="Last check-in (IST)" value={formatDateTime(agent.lastSeenAt)} />
              </>
            ) : (
              <div style={{ color: '#9CA3AF', fontSize: 13, padding: '12px 0' }}>No agent paired yet.</div>
            )}
          </div>

          {/* QR Code */}
          <div className={styles.card}>
            <div className={styles.cardTitle}><QrCode size={15} color="#D97706" /> Shop QR Code</div>
            <ShopQrPoster shop={shop} />
          </div>
        </div>

        <AdminOwnerLogin shopId={shop.id} username={shop.user?.username ?? null} />

        {/* Settings */}
        <div className={styles.card} id="settings" style={{ marginBottom: 18 }}>
          <div className={styles.cardTitle}><Settings size={15} color="#D97706" /> Shop Settings</div>
          <SettingsPanel shop={shop} />
        </div>

        {/* Recent Orders */}
        <div className={styles.card}>
          <div className={styles.cardTitle}><FileText size={15} color="#D97706" /> Recent Orders</div>
          {recentOrders.length === 0 ? (
            <div style={{ color: '#9CA3AF', fontSize: 13, padding: '20px 0', textAlign: 'center' }}>No orders yet.</div>
          ) : (
            <div className={styles.tableWrap}>
              <table className={styles.ordersTable}>
                <thead>
                  <tr>
                    <th>Order #</th>
                    <th>Customer</th>
                    <th>Pages</th>
                    <th>Mode</th>
                    <th>Amount</th>
                    <th>Status</th>
                    <th>Date</th>
                  </tr>
                </thead>
                <tbody>
                  {recentOrders.map((o) => {
                    const { settings } = o;
                    const mode = settings && typeof settings === 'object' && !Array.isArray(settings) && settings.mode === 'COLOR' ? 'COLOR' : 'BW';
                    return (
                      <tr key={o.id}>
                        <td style={{ fontFamily: 'monospace', fontSize: 12 }}>{o.orderNumber}</td>
                        <td>{o.customerName || <span style={{ color: '#D1D5DB' }}>—</span>}</td>
                        <td>{o.pageCount}</td>
                        <td>
                          <span style={{ fontSize: 11, fontWeight: 600, padding: '2px 7px', borderRadius: 10, background: mode === 'COLOR' ? '#DBEAFE' : '#F3F4F6', color: mode === 'COLOR' ? '#1D4ED8' : '#6B7280' }}>
                            {mode}
                          </span>
                        </td>
                        <td style={{ fontWeight: 600 }}>{fmtCurrency(o.totalAmount)}</td>
                        <td><OrderStatusBadge status={o.status} /></td>
                        <td style={{ fontSize: 12, color: '#6B6860' }}>{formatDateTime(o.createdAt)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
