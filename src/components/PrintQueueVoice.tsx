'use client';

import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Volume2 } from 'lucide-react';
import styles from './customer-print.module.css';

export default function PrintQueueVoice({ orderId, printing }: { orderId: string; printing: boolean }) {
  const [showCaption, setShowCaption] = useState(false);
  const currentSpeech = useRef<SpeechSynthesisUtterance | null>(null);
  const announced = useRef(false);
  const storageKey = `scanitprintit:queue-announced:${orderId}`;
  const announcement = printing ? 'धन्यवाद। आपकी फ़ाइलें प्रिंट हो रही हैं।' : 'धन्यवाद। आपका प्रिंट जल्द शुरू होगा।';

  function play(manual: boolean) {
    const speech = window.speechSynthesis;
    if (!speech || !window.SpeechSynthesisUtterance) {
      if (manual) setShowCaption(true);
      return;
    }
    if (!manual) {
      if (announced.current || currentSpeech.current || document.hidden) return;
      try {
        if (sessionStorage.getItem(storageKey)) return;
      } catch { /* Voice still works when session storage is unavailable. */ }
    }

    if (currentSpeech.current) speech.cancel();
    const utterance = new SpeechSynthesisUtterance(announcement);
    utterance.lang = 'hi-IN';
    const hindiVoice = speech.getVoices().find(voice => /^hi(?:[-_]|$)/i.test(voice.lang));
    if (hindiVoice) utterance.voice = hindiVoice;
    utterance.onstart = () => {
      if (currentSpeech.current !== utterance) return;
      announced.current = true;
      setShowCaption(false);
      try { sessionStorage.setItem(storageKey, '1'); } catch { /* Storage is optional. */ }
    };
    utterance.onend = () => { if (currentSpeech.current === utterance) currentSpeech.current = null; };
    utterance.onerror = event => {
      if (currentSpeech.current !== utterance) return;
      currentSpeech.current = null;
      if (manual && event.error !== 'canceled' && event.error !== 'interrupted') setShowCaption(true);
    };
    currentSpeech.current = utterance;
    speech.speak(utterance);
  }

  const announce = useEffectEvent(() => play(false));
  useEffect(() => {
    const onVisible = () => announce();
    const timer = window.setTimeout(onVisible, 0);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      if (currentSpeech.current) {
        currentSpeech.current = null;
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  return <div className={styles.voiceUpdate}>
    <button className={styles.voiceButton} type="button" onClick={() => play(true)}>
      <Volume2 size={16} aria-hidden="true" /> Play Hindi update
    </button>
    {showCaption && <p lang="hi" role="status">{announcement}</p>}
  </div>;
}
