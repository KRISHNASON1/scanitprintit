import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Payment finished', robots: { index: false, follow: false } };

// Cashfree returns here after a plan payment. The Windows app closes this window and confirms the
// payment with the server itself, so this page only tells the owner where to look.
export default function PlanPayDonePage() {
  return <main style={{
    minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 24, textAlign: 'center',
    fontFamily: 'system-ui, -apple-system, "Segoe UI", sans-serif', background: '#f7f5f0', color: '#1d1b16',
  }}>
    <div>
      <h1 style={{ fontSize: 22, margin: '0 0 8px' }}>Payment finished</h1>
      <p style={{ margin: 0, color: '#5c574c' }}>Go back to the ScanItPrintIt app to see your plan.</p>
    </div>
  </main>;
}
