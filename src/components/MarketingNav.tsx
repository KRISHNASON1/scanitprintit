'use client';

import DocumentLink from './DocumentLink';
import { useRef, useState } from 'react';
import Image from 'next/image';
import styles from './marketing.module.css';

export default function MarketingNav({ currentPath }: { currentPath?: string }) {
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const links = [['/#how', 'How it works'], ['/compatibility', 'Compatibility'], ['/pricing', 'Pricing'], ['/setup', 'Setup'], ['/contact', 'Support']];
  return (
    <nav className={styles.nav} aria-label="Main navigation" onKeyDown={event => {
      if (event.key === 'Escape' && open) { setOpen(false); toggle.current?.focus(); }
    }}>
      <div className={styles.navInner}>
        <DocumentLink href="/" aria-label="ScanItPrintIt home" onClick={() => setOpen(false)}>
          <Image src="/logo-full.png" alt="ScanItPrintIt" width={144} height={48} className={styles.logo} preload unoptimized />
        </DocumentLink>
        <div className={styles.desktopLinks}>{links.map(([href, name]) => (
          <DocumentLink key={href} href={href} aria-current={currentPath === href ? 'page' : undefined}>{name}</DocumentLink>
        ))}</div>
        <div className={styles.navActions}>
          <DocumentLink href="/login" className={styles.login}>Shop login</DocumentLink>
          <DocumentLink href="/#trial" className={styles.navCta} onClick={() => setOpen(false)}>Free trial <span aria-hidden="true">↗</span></DocumentLink>
          <button ref={toggle} className={styles.menuButton} aria-expanded={open} aria-controls="mobile-navigation" onClick={() => setOpen(!open)}>{open ? 'Close' : 'Menu'}</button>
        </div>
      </div>
      <div id="mobile-navigation" className={styles.mobileLinks} hidden={!open}>
        {links.map(([href, name]) => (
          <DocumentLink key={href} href={href} aria-current={currentPath === href ? 'page' : undefined} onClick={() => setOpen(false)}>{name}</DocumentLink>
        ))}
        <DocumentLink href="/login" onClick={() => setOpen(false)}>Shop login</DocumentLink>
      </div>
    </nav>
  );
}
