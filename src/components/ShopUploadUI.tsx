'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { put } from '@vercel/blob/client';
import { ArrowRight, Check, File, FileImage, LoaderCircle, LockKeyhole, Minus, Plus, Printer, Upload, X } from 'lucide-react';
import { CustomerPrintFrame, rupees } from './CustomerPrintFrame';
import { officeFileExtension, printFileAccept, validatePrintFile } from '@/lib/print-formats';
import { basePrice, bulkRates } from '@/lib/print-pricing';
import type { ShopPrintInfo } from '@/lib/shop-print-info';
import styles from './customer-print.module.css';

type Selection = {
  id: string;
  file: File;
  percent?: number;
  ticket?: string;
  receipt?: string;
  pages?: number;
  preparedAt?: number;
};

const fileSize = (size: number) => size < 1_000_000 ? `${Math.max(1, Math.round(size / 1000))} KB` : `${(size / 1_000_000).toFixed(1)} MB`;
const fileCount = (count: number) => `${count} ${count === 1 ? 'file' : 'files'}`;

async function jsonPost<T>(url: string, body: unknown, signal: AbortSignal): Promise<T> {
  const res = await fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) throw new Error(data?.error || 'Something went wrong. Please try again.');
  return data;
}

type UploadSlot = ({ pathname: string; uploadToken: string } | { uploadUrl: string }) & { contentType: string; ticket: string };

async function uploadFile(file: File, slot: UploadSlot, signal: AbortSignal, progress: (percent: number) => void) {
  try {
    if ('uploadUrl' in slot) {
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(19 * 60_000)]);
      deadline.throwIfAborted();
      await new Promise<void>((resolve, reject) => {
        const request = new XMLHttpRequest();
        const abort = () => request.abort();
        request.open('PUT', slot.uploadUrl);
        request.setRequestHeader('Content-Type', slot.contentType);
        request.setRequestHeader('If-None-Match', '*');
        request.upload.onprogress = event => {
          if (event.lengthComputable) progress(Math.min(99, Math.floor(event.loaded * 100 / event.total)));
        };
        request.onload = () => request.status >= 200 && request.status < 300 ? resolve() : reject(new Error('Upload failed'));
        request.onerror = () => reject(new Error('Upload failed'));
        request.onabort = () => reject(deadline.reason);
        request.onloadend = () => deadline.removeEventListener('abort', abort);
        deadline.addEventListener('abort', abort, { once: true });
        request.send(file);
      });
      return;
    }
    await put(slot.pathname, file, {
      access: 'private', token: slot.uploadToken, contentType: slot.contentType,
      multipart: file.size >= 8_000_000,
      abortSignal: AbortSignal.any([signal, AbortSignal.timeout(19 * 60_000)]),
      onUploadProgress: event => progress(Math.min(99, Math.floor(event.percentage))),
    });
  } catch {
    signal.throwIfAborted();
    throw new Error('The file could not be uploaded. Check your connection and try again.');
  }
}

export default function ShopUploadUI({ shop }: { shop: ShopPrintInfo }) {
  const router = useRouter();
  const [files, setFiles] = useState<Selection[]>([]);
  const [mode, setMode] = useState<'BW' | 'COLOR'>('BW');
  const [sides, setSides] = useState<'SINGLE' | 'DOUBLE'>('SINGLE');
  const [copies, setCopies] = useState(1);
  const [dragging, setDragging] = useState(false);
  const [activity, setActivity] = useState<{ id?: string; label: string } | null>(null);
  const [error, setError] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const active = useRef<AbortController | null>(null);
  const orderId = useRef<string | null>(null);
  const { open, trial } = shop;
  const trialPrint = trial === 'active' || trial === 'expired';
  const submitLabel = trialPrint ? 'Print for free' : 'Review & pay';

  const price = (printMode: 'BW' | 'COLOR') => basePrice(shop.pricingTiers, printMode);
  // Bulk rates for a mode, e.g. "₹1.50 from 100 pages, ₹1.00 from 500 pages".
  function bulkOffer(printMode: 'BW' | 'COLOR') {
    return bulkRates(shop.pricingTiers, printMode)
      .map(rate => `${rupees.format(rate.pricePerPage)} from ${rate.minPages} pages`).join(', ');
  }

  function addFiles(list: FileList) {
    if (active.current || !open) return;
    const additions: Selection[] = [];
    const issues: string[] = [];
    for (const file of Array.from(list)) {
      const issue = validatePrintFile(file);
      if (issue) issues.push(`${file.name}: ${issue}`);
      else additions.push({ id: crypto.randomUUID(), file });
    }
    setError(issues.join(' '));
    orderId.current = null;
    setFiles(prev => [...prev, ...additions]);
  }

  function amend(id: string, update: Partial<Selection>) {
    setFiles(prev => prev.map(item => item.id === id ? { ...item, ...update } : item));
  }

  async function submitOrder() {
    if (!files.length || active.current || !open) return;
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    const receipts: string[] = [];
    let currentName = '';
    setError('');
    try {
      for (const [index, item] of files.entries()) {
        signal.throwIfAborted();
        if (item.receipt && item.preparedAt && Date.now() - item.preparedAt < 35 * 60_000) {
          receipts.push(item.receipt);
          continue;
        }
        currentName = item.file.name;
        const count = `file ${index + 1} of ${files.length}`;
        let ticket = item.ticket;
        if (!ticket || item.preparedAt) {
          setActivity({ id: item.id, label: `Uploading ${count}` });
          amend(item.id, { percent: 0 });
          const slot = await jsonPost<UploadSlot>('/api/uploads',
            { action: 'begin', shopId: shop.id, name: item.file.name, bytes: item.file.size }, signal);
          await uploadFile(item.file, slot, signal, percent => amend(item.id, { percent }));
          ticket = slot.ticket;
          amend(item.id, { ticket });
        }
        setActivity({ id: item.id, label: officeFileExtension(item.file.name) ? `Converting ${count}` : `Checking ${count}` });
        amend(item.id, { percent: 100, receipt: undefined });
        let prepared: { receipt: string; pages: number };
        try {
          prepared = await jsonPost('/api/uploads', { action: 'finish', ticket }, signal);
        } catch (cause) {
          if (cause instanceof Error && /expired|finished uploading/.test(cause.message)) {
            amend(item.id, { ticket: undefined, percent: undefined });
          }
          throw cause;
        }
        receipts.push(prepared.receipt);
        amend(item.id, { ...prepared, preparedAt: Date.now() });
      }
      currentName = '';
      setActivity({ label: trialPrint ? 'Sending to the shop' : 'Preparing your review' });
      orderId.current ??= crypto.randomUUID();
      const result = await jsonPost<{ orderId: string }>('/api/orders', {
        orderId: orderId.current, shopId: shop.id, receipts, printMode: mode, sides, copies,
      }, signal);
      router.push(`/o/${result.orderId}`);
    } catch (cause) {
      if (signal.aborted) setError(`Upload stopped. Choose ${submitLabel} to continue.`);
      else setError(`${currentName ? currentName + ': ' : ''}${cause instanceof Error ? cause.message : 'Please try again.'}`);
    } finally {
      active.current = null;
      setActivity(null);
    }
  }

  const busy = !!activity;
  const count = fileCount(files.length);
  const selectedPrice = price(mode);

  return (
    <CustomerPrintFrame shop={shop.name} stage={1} trialPrint={trialPrint}>
      <section className={styles.hero}>
        <div className={styles.heroContent}>
          <h1>{trialPrint ? 'Free trial print' : 'Print your files'}</h1>
          <p>{trialPrint ? 'Upload your files and send them to the shop’s printer. No payment required.' : 'Add your documents, choose how to print, and pay from your phone.'}</p>
        </div>
        <div aria-hidden="true" className={styles.paperArt}><i /><i /><i><Printer size={34} strokeWidth={1.5} /></i></div>
      </section>

      <div className={styles.columns}>
        <section className={styles.card} aria-labelledby="files-heading">
          <div className={styles.cardHeader}>
            <h2 id="files-heading">Your files</h2>
            {files.length > 0 && <span className={styles.count}>{count} added</span>}
          </div>
          {!open && <div className={styles.notice}>{trial === 'expired' ? 'This shop’s free trial has ended.' : 'This shop is not accepting orders right now.'}</div>}
          <div className={styles.dropzone} data-dragging={dragging}
            onDragOver={event => { event.preventDefault(); if (!busy && open) setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={event => { event.preventDefault(); setDragging(false); addFiles(event.dataTransfer.files); }}>
            <Upload size={23} strokeWidth={1.8} className={styles.uploadIcon} aria-hidden="true" />
            <button type="button" className={styles.chooseButton} disabled={!open || busy} onClick={() => fileInput.current?.click()}>
              {files.length ? 'Add more files' : 'Choose files'}
            </button>
            <p className={styles.dropHelp}>or drop files here · up to <strong>100 MB each</strong></p>
            <input ref={fileInput} type="file" multiple accept={printFileAccept} hidden aria-label="Choose print files" onChange={event => {
              if (event.target.files) addFiles(event.target.files);
              event.target.value = '';
            }} />
          </div>
          <p className={styles.formats}>PDF, Word, Excel, PowerPoint, JPG, PNG and WebP</p>
          {files.length > 0 && (
            <ul className={styles.fileList}>
              {files.map(item => (
                <li key={item.id} className={styles.fileRow} data-selected={activity?.id !== item.id || !!item.receipt}>
                  <span className={styles.fileIcon} aria-hidden="true">{item.file.type.startsWith('image/') ? <FileImage size={18} /> : <File size={18} />}</span>
                  <div className={styles.fileText}>
                    <strong title={item.file.name}>{item.file.name}</strong>
                    <small>{fileSize(item.file.size)}{item.pages ? ` · ${item.pages} ${item.pages === 1 ? 'page' : 'pages'}` : ''}</small>
                    {activity?.id === item.id && item.percent !== undefined && (
                      <progress aria-label={`Upload progress for ${item.file.name}`} max={100} value={item.percent} />
                    )}
                  </div>
                  {(activity?.id !== item.id || item.receipt) && (
                    <span className={styles.fileReady}><Check size={15} aria-hidden="true" />{item.receipt ? 'Uploaded' : 'Added'}</span>
                  )}
                  <button type="button" className={styles.iconButton} aria-label={`Remove ${item.file.name}`} disabled={busy}
                    onClick={() => { orderId.current = null; setFiles(prev => prev.filter(file => file.id !== item.id)); setError(''); }}><X size={17} /></button>
                </li>
              ))}
            </ul>
          )}
          {error && <p role="alert" className={styles.error}>{error}</p>}
        </section>

        <section className={styles.card} aria-labelledby="settings-heading">
          <div className={styles.cardHeader}><h2 id="settings-heading">Print settings</h2></div>
          <fieldset className={styles.options} disabled={busy || !open}>
            <legend>Colour</legend>
            <div>
              <label><input type="radio" name="mode" checked={mode === 'BW'} onChange={() => { orderId.current = null; setMode('BW'); }} />
                <span>Black & white{!trialPrint && <small>{rupees.format(price('BW'))} / page{bulkOffer('BW') && <><br /><span className={styles.bulkNote}>{bulkOffer('BW')}</span></>}</small>}</span></label>
              <label><input type="radio" name="mode" checked={mode === 'COLOR'} onChange={() => { orderId.current = null; setMode('COLOR'); }} />
                <span>Colour{!trialPrint && <small>{rupees.format(price('COLOR'))} / page{bulkOffer('COLOR') && <><br /><span className={styles.bulkNote}>{bulkOffer('COLOR')}</span></>}</small>}</span></label>
            </div>
          </fieldset>
          <fieldset className={styles.options} disabled={busy || !open}>
            <legend>Paper sides</legend>
            <div>
              <label><input type="radio" name="sides" checked={sides === 'SINGLE'} onChange={() => { orderId.current = null; setSides('SINGLE'); }} /><span>Single-sided</span></label>
              <label><input type="radio" name="sides" checked={sides === 'DOUBLE'} onChange={() => { orderId.current = null; setSides('DOUBLE'); }} /><span>Double-sided</span></label>
            </div>
          </fieldset>
          <div className={styles.copyRow}>
            <div><strong>Copies</strong><small>Of each file</small></div>
            <div className={styles.counter}>
              <button type="button" className={styles.iconButton} disabled={copies === 1 || busy || !open} aria-label="Remove one copy"
                onClick={() => { orderId.current = null; setCopies(n => Math.max(1, n - 1)); }}><Minus size={17} /></button>
              <output aria-label="Copies">{copies}</output>
              <button type="button" className={styles.iconButton} disabled={busy || !open} aria-label="Add one copy"
                onClick={() => { orderId.current = null; setCopies(n => n + 1); }}><Plus size={17} /></button>
            </div>
          </div>
        </section>
      </div>

      <div className={styles.actionBar}>
        <div aria-live="polite">
          <strong>{activity?.label || (files.length ? count : 'Choose files to continue')}</strong>
          <small>{activity ? 'Keep this page open' : trialPrint ? 'For testing only' : `${rupees.format(selectedPrice)} per page${bulkOffer(mode) ? ` · ${bulkOffer(mode)}` : ''} · Total shown at review`}</small>
        </div>
        <div className={styles.actionButtons}>
          {busy && <button className={styles.textButton} type="button" onClick={() => active.current?.abort()}>Stop</button>}
          <button type="button" className={styles.primary} disabled={!files.length || busy || !open} onClick={submitOrder}>
            {busy ? <><LoaderCircle size={17} className={styles.spinner} /> Working…</> : <>{submitLabel} <ArrowRight size={19} /></>}
          </button>
        </div>
      </div>
      <p className={styles.privacy}><LockKeyhole size={14} /> Files are stored privately for this print order.</p>
    </CustomerPrintFrame>
  );
}
