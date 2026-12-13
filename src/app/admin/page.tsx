import { redirect } from 'next/navigation';
import { Suspense } from 'react';
import PlatformAdminUI from '@/components/PlatformAdminUI';
import AdminTrials from '@/components/AdminTrials';
import AdminSalesmen from '@/components/AdminSalesmen';
import { AdminFrame, AdminPageLoading, adminSections } from '@/components/AdminFinanceShared';
import { getPlatformAdmin } from '@/lib/admin-session';
import { loadAdminRegister } from '@/lib/admin-register';
import { indiaDay, DAY_MS, payoutWindow } from '@/lib/shop-finance';

export const dynamic = 'force-dynamic';

export default async function PlatformAdminPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [admin, query] = await Promise.all([getPlatformAdmin(), searchParams]);
  if (!admin) redirect('/admin/sign-in');
  const now = new Date();
  const window = payoutWindow(query.day, now);
  const search = typeof query.q === 'string' ? query.q.trim().slice(0, 120) : '';
  const requestedFilter = typeof query.filter === 'string' ? query.filter : '';
  if (query.view === 'subscriptions' && requestedFilter === 'trials') {
    redirect('/admin?' + new URLSearchParams({ view: 'trials', day: window.day, q: search }));
  }
  const view = query.view === 'subscriptions' || query.view === 'shops' || query.view === 'trials' || query.view === 'salesmen' ? query.view : 'payouts';
  const filters: Record<typeof view, string[]> = {
    subscriptions: ['due'], shops: ['ACTIVE', 'DRAFT', 'SUSPENDED'], payouts: ['action', 'paid'],
    trials: ['active', 'expired', 'converted'], salesmen: [],
  };
  const filter = filters[view].includes(requestedFilter) ? requestedFilter : '';
  return <AdminFrame section={view} day={window.day}>
    <Suspense key={JSON.stringify([view, window.day, search, filter])} fallback={<AdminPageLoading title={adminSections[view].label} />}>
      {view === 'salesmen' ? <AdminSalesmen now={now} />
        : view === 'trials' ? <AdminTrials day={window.day} now={now} search={search} filter={filter} />
        : <AdminRegister view={view} window={window} now={now} search={search} filter={filter} />}
    </Suspense>
  </AdminFrame>;
}

async function AdminRegister({ view, window, now, search, filter }: {
  view: Parameters<typeof loadAdminRegister>[0]; window: ReturnType<typeof payoutWindow>; now: Date; search: string; filter: string;
}) {
  const { shops, subscriptionTotal } = await loadAdminRegister(view, window, now);
  return <PlatformAdminUI shops={shops} day={window.day} maxDay={window.today}
    today={indiaDay(now)} sevenDays={indiaDay(+now + 7 * DAY_MS)}
    search={search} filter={filter} subscriptionTotal={subscriptionTotal} view={view} />;
}
