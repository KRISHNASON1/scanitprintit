'use client';

import { useEffect, useState } from 'react';
import { SUPPORT_WHATSAPP_URL } from '@/lib/marketing';
import styles from './whatsapp-float.module.css';

const PREFILLED_MESSAGE = 'Hi ScanItPrintIt! Mera print shop hai, mujhe printing automate karne ke baare mein jaanna hai.';
const SHOW_BUTTON_AFTER_MS = 3000;
const SHOW_NOTIFICATION_AFTER_MS = 2000;
const TYPING_MS = 1200;
// Within one visit the box shows instantly on every page. After this long away, the visit
// counts as new: the 3-second intro plays again and a closed chat comes back.
const VISIT_GAP_MS = 30 * 60 * 1000;
const STORAGE_KEY = 'sipi-wa-visit';

type Visit = { time: string; lastSeen: number; closed: boolean };

function readVisit(): Visit | null {
  try {
    const visit = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? 'null') as Visit | null;
    if (!visit || typeof visit.lastSeen !== 'number' || Date.now() - visit.lastSeen > VISIT_GAP_MS) return null;
    return visit;
  } catch { return null; }
}
function writeVisit(visit: Visit) {
  try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(visit)); } catch { /* storage blocked: intro just replays */ }
}

function WhatsAppIcon({ className }: { className: string }) {
  return <svg className={className} viewBox="0 0 32 32" aria-hidden="true"><path fill="currentColor" d="M16.04 3C9.4 3 4 8.36 4 14.96c0 2.3.65 4.45 1.8 6.28L4 29l7.97-1.76a12.1 12.1 0 0 0 4.07.7C22.67 27.94 28 22.58 28 15.98 28 9.36 22.67 3 16.04 3Zm0 22.83c-1.27 0-2.5-.23-3.66-.68l-.52-.2-4.73 1.05 1.08-4.55-.34-.55a9.8 9.8 0 0 1-1.6-5.37c0-5.43 4.4-9.84 9.8-9.84 5.39 0 9.77 4.73 9.77 10.29 0 5.43-4.39 9.85-9.8 9.85Zm5.37-7.36c-.3-.15-1.75-.86-2.02-.96-.27-.1-.47-.15-.66.15-.2.3-.76.96-.93 1.16-.17.2-.34.22-.64.07-.3-.15-1.25-.46-2.38-1.47a8.9 8.9 0 0 1-1.65-2.05c-.17-.3-.02-.46.13-.6.13-.14.3-.35.44-.52.15-.18.2-.3.3-.5.1-.2.05-.37-.02-.52-.08-.15-.67-1.6-.92-2.2-.24-.57-.48-.5-.66-.5h-.57c-.2 0-.52.08-.79.37-.27.3-1.03 1-1.03 2.46 0 1.45 1.06 2.86 1.2 3.05.15.2 2.08 3.17 5.03 4.45.7.3 1.25.48 1.68.62.7.22 1.35.19 1.86.12.57-.09 1.75-.72 2-1.41.25-.7.25-1.29.17-1.41-.07-.13-.27-.2-.57-.35Z"/></svg>;
}

export default function WhatsAppFloat() {
  const [visible, setVisible] = useState(false);
  const [notify, setNotify] = useState(false);
  const [typing, setTyping] = useState(true);
  const [chatClosed, setChatClosed] = useState(false);
  const [instant, setInstant] = useState(false);
  const [time, setTime] = useState('');

  useEffect(() => {
    const visit = readVisit();
    if (visit) {
      writeVisit({ ...visit, lastSeen: Date.now() });
      const showNow = window.setTimeout(() => {
        setInstant(true);
        setTime(visit.time);
        setChatClosed(visit.closed);
        setVisible(true);
        setNotify(true);
        setTyping(false);
      }, 0);
      return () => window.clearTimeout(showNow);
    }

    const now = new Date().toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
    const showTimer = window.setTimeout(() => { setVisible(true); writeVisit({ time: now, lastSeen: Date.now(), closed: false }); }, SHOW_BUTTON_AFTER_MS);
    const notifyTimer = window.setTimeout(() => { setTime(now); setNotify(true); }, SHOW_BUTTON_AFTER_MS + SHOW_NOTIFICATION_AFTER_MS);
    const typingTimer = window.setTimeout(() => setTyping(false), SHOW_BUTTON_AFTER_MS + SHOW_NOTIFICATION_AFTER_MS + TYPING_MS);
    return () => { window.clearTimeout(showTimer); window.clearTimeout(notifyTimer); window.clearTimeout(typingTimer); };
  }, []);

  const closeChat = () => {
    setChatClosed(true);
    writeVisit({ time, lastSeen: Date.now(), closed: true });
  };

  const href = `${SUPPORT_WHATSAPP_URL}?text=${encodeURIComponent(PREFILLED_MESSAGE)}`;

  return <div className={`${styles.wrap} ${visible ? styles.visible : ''} ${instant ? styles.instant : ''}`} aria-hidden={!visible}>
    {notify && !chatClosed && <div className={styles.chat} role="dialog" aria-label="WhatsApp chat with ScanItPrintIt">
      <div className={styles.header}>
        <span className={styles.avatar}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/icon.png" alt="" width={40} height={40} />
          <span className={styles.onlineDot} />
        </span>
        <div className={styles.headerText}>
          <strong>ScanItPrintIt</strong>
          <span>{typing ? 'typing…' : 'online'}</span>
        </div>
        <button type="button" className={styles.close} aria-label="Close chat" onClick={closeChat}>×</button>
      </div>

      <div className={styles.body}>
        {typing
          ? <div className={`${styles.message} ${styles.typing}`} aria-label="ScanItPrintIt is typing"><i /><i /><i /></div>
          : <div className={styles.message} role="status">
            <p>Namaste 🙏<br />Print shop ke liye setup, pricing ya kuch bhi doubt ho toh seedha WhatsApp pe pooch lo. Hum turant reply karenge! 😊</p>
            <span className={styles.meta}>{time}</span>
          </div>}
      </div>

      <a className={styles.footer} href={href} target="_blank" rel="noreferrer" tabIndex={visible ? 0 : -1}>
        <span className={styles.input}>Message likho…</span>
        <span className={styles.send} aria-hidden="true"><svg viewBox="0 0 24 24"><path fill="currentColor" d="M2.01 21 23 12 2.01 3 2 10l15 2-15 2z" /></svg></span>
        <span className={styles.srOnly}>Chat on WhatsApp</span>
      </a>
    </div>}

    <a className={styles.button} href={href} target="_blank" rel="noreferrer" tabIndex={visible ? 0 : -1} aria-label="Chat with ScanItPrintIt on WhatsApp">
      <WhatsAppIcon className={styles.icon} />
      <span>WhatsApp</span>
      {notify && <span className={styles.badge} aria-label="1 new message">1</span>}
    </a>
  </div>;
}
