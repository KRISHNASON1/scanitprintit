import DocumentLink from './DocumentLink';
import type { ReactNode } from 'react';
import { DM_Sans, Instrument_Serif } from 'next/font/google';
import MarketingNav from './MarketingNav';
import WhatsAppFloat from './WhatsAppFloat';
import { SUPPORT_EMAIL, SUPPORT_PHONE, SUPPORT_WHATSAPP_URL } from '@/lib/marketing';
import styles from './marketing.module.css';

const sans = DM_Sans({ subsets: ['latin'], variable: '--marketing-sans', display: 'swap' });
const serif = Instrument_Serif({ subsets: ['latin'], weight: '400', style: ['normal', 'italic'], variable: '--marketing-serif', display: 'swap' });

export default function MarketingShell({ children, currentPath }: { children: ReactNode; currentPath?: string }) {
  return <div className={`${styles.site} ${sans.variable} ${serif.variable}`}>
    <a className={styles.skipLink} href="#main-content">Skip to content</a>
    <MarketingNav currentPath={currentPath} />
    <main id="main-content" tabIndex={-1}>{children}</main>
    <footer className={styles.footer}>
      <div className={styles.footerTop}>
        <div><DocumentLink href="/" className={styles.wordmark}>scan<span>it</span>print<span>it</span>.</DocumentLink><p>Print shop software by Enclope Enterprises.</p><p>Built for Indian copy shops and cyber cafes.</p></div>
        <nav aria-label="Resources"><DocumentLink href="/setup">Windows setup guide</DocumentLink><DocumentLink href="/compatibility">Printer compatibility</DocumentLink><DocumentLink href="/pricing">Plans & trial details</DocumentLink></nav>
        <nav aria-label="Company and policies"><DocumentLink href="/about">About ScanItPrintIt</DocumentLink><DocumentLink href="/privacy">Privacy Policy</DocumentLink><DocumentLink href="/terms">Terms & Conditions</DocumentLink><DocumentLink href="/refund-policy">Refunds & Cancellations</DocumentLink><DocumentLink href="/fulfilment">Print Pickup & Plan Activation</DocumentLink><DocumentLink href="/contact">Contact & Support</DocumentLink></nav>
        <div><a href={SUPPORT_WHATSAPP_URL} target="_blank" rel="noreferrer">{SUPPORT_PHONE}</a><a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a><DocumentLink href="/login">Shop login</DocumentLink></div>
      </div>
      <div className={styles.footerBottom}><span>© {new Date().getFullYear()} Enclope Enterprises</span><span>Your printer. Your prices. A clearer queue.</span></div>
    </footer>
    <WhatsAppFloat />
  </div>;
}
