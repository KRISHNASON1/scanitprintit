'use client';

import { useEffect, useState } from 'react';
import { Download, LogOut } from 'lucide-react';
import styles from './admin-finance.module.css';

export function AdminServiceWorker() {
  useEffect(() => {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/admin-sw.js', { scope: '/admin', updateViaCache: 'none' })
        .catch(error => console.warn('Unable to start the admin app service worker.', error));
    }
  }, []);
  return null;
}

export function AdminHashScroll() {
  useEffect(() => {
    // Next can handle the fragment while the loading UI is still mounted.
    // Give the real target a chance to scroll once it appears.
    if (!window.location.hash || window.scrollY !== 0) return;
    document.getElementById(window.location.hash.slice(1))?.scrollIntoView();
  }, []);
  return null;
}

export function AdminAppActions() {
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState('');

  async function signOut() {
    setSigningOut(true);
    setError('');
    try {
      const response = await fetch('/api/auth/logout', { method: 'POST' });
      if (!response.ok) throw new Error();
      window.location.replace('/admin/sign-in');
    } catch {
      setError('Could not sign out. Check your connection and try again.');
      setSigningOut(false);
    }
  }

  return <div className={styles.appActions}>
    <details className={styles.installApp}>
      <summary className={styles.signOut}><Download size={16} aria-hidden="true" /> Install admin app</summary>
      <div className={styles.installHelp}>
        <p>Chrome and Edge use the install icon in the address bar or the browser menu.</p>
        <p>In Safari, choose Add to Dock on Mac or Share → Add to Home Screen on iPhone.</p>
      </div>
    </details>
    <button type="button" className={styles.signOut} onClick={signOut} disabled={signingOut}>
      <LogOut size={16} aria-hidden="true" /> {signingOut ? 'Signing out…' : 'Sign out'}
    </button>
    {error && <p role="alert" className={styles.installHelp}>{error}</p>}
  </div>;
}
