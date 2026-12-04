import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { AdminServiceWorker } from '@/components/AdminApp';

export const metadata: Metadata = {
  title: 'ScanItPrintIt Admin',
  manifest: '/admin-app.webmanifest',
  icons: { apple: '/admin-icons/icon-192.png' },
  appleWebApp: { capable: true, title: 'ScanItPrintIt Admin' },
  robots: { index: false, follow: false },
};

export const viewport: Viewport = { themeColor: '#f7f5f1' };

export default function AdminLayout({ children }: { children: ReactNode }) {
  return <><AdminServiceWorker />{children}</>;
}
