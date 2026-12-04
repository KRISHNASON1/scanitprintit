import type { Metadata } from 'next';
import QrEntryUI from '@/components/QrEntryUI';

export const metadata: Metadata = {
  title: 'Print at this shop | ScanItPrintIt',
  robots: { index: false, follow: false },
};

export default function QrEntryPage() {
  return <QrEntryUI />;
}
