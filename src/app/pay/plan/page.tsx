import type { Metadata } from 'next';
import PlanCheckout from './PlanCheckout';

export const metadata: Metadata = { title: 'Pay for your plan', robots: { index: false, follow: false } };

// Opened by the Windows app in its payment window. The Cashfree session arrives in the URL hash,
// so it never reaches this server's logs.
export default function PlanPayPage() {
  return <PlanCheckout />;
}
