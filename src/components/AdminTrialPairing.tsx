'use client';

import { useState } from 'react';
import styles from './admin-finance.module.css';

export default function AdminTrialPairing({ shopId }: { shopId: string }) {
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function generateCode() {
    setBusy(true);
    setCode('');
    setError('');
    try {
      const response = await fetch('/api/owner/pair', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ shopId }),
      });
      const result = await response.json();
      if (!response.ok || !result.code) throw new Error(result.error || 'Could not generate code.');
      setCode(result.code);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not generate code.');
    } finally {
      setBusy(false);
    }
  }
  return <div>
    <button className={styles.button} type="button" disabled={busy} onClick={generateCode}>
      {busy ? 'Generating…' : 'Generate pairing code'}
    </button>
    {code && <p role="status"><strong>{code}</strong> · Valid for 15 minutes. Pairing another PC replaces the existing device.</p>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
