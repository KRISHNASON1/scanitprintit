'use client';

import { useState } from 'react';
import styles from './admin-finance.module.css';

export type ShopCredentials = { username: string; password: string };

export default function AdminLoginDetails({ credentials }: { credentials: ShopCredentials }) {
  const [message, setMessage] = useState('');

  function loginText() {
    return `ScanItPrintIt shop sign-in: ${window.location.origin}/login\nUsername: ${credentials.username}\nPassword: ${credentials.password}\n`;
  }

  async function copyLogin() {
    try {
      await navigator.clipboard.writeText(loginText());
      setMessage('Login copied.');
    } catch {
      setMessage('Select the credentials to copy them, or download the login.');
    }
  }

  function downloadLogin() {
    const url = URL.createObjectURL(new Blob([loginText()], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'ScanItPrintIt-shop-login.txt';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
  }

  return <div className={styles.stack}>
    <dl className={styles.keyValues}>
      <div><dt>Username</dt><dd><code>{credentials.username}</code></dd></div>
      <div><dt>Password</dt><dd><code>{credentials.password}</code></dd></div>
    </dl>
    <p className={styles.small}>Save these credentials before leaving this page and share them securely with the shop owner.</p>
    <div className={styles.controls}>
      <button type="button" className={styles.primary} onClick={() => void copyLogin()}>Copy login</button>
      <button type="button" className={styles.button} onClick={downloadLogin}>Download login</button>
    </div>
    {message && <p role="status" className={styles.small}>{message}</p>}
  </div>;
}
