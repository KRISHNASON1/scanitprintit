'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { put } from '@vercel/blob/client';
import { ArrowRight, Copy, Expand, File, FileImage, FileText, LoaderCircle, LockKeyhole, Minus, Palette, Plus, Trash2, Upload, X } from 'lucide-react';
import { CustomerPrintFrame, rupees } from './CustomerPrintFrame';
import FilePreviewSheet from './FilePreviewSheet';
import { inspectFile, type LocalPreview } from '@/lib/local-preview';
import { officeFileExtension, printFileAccept, validatePrintFile } from '@/lib/print-formats';
import { basePrice, bulkRates, MAX_COPIES, MAX_ORDER_FILES, priceFor } from '@/lib/print-pricing';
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
  preview?: LocalPreview;
};

const fileSize = (size: number) => size < 1_000_000 ? `${Math.max(1, Math.round(size / 1000))} KB` : `${(size / 1_000_000).toFixed(1)} MB`;
const fileCount = (count: number) => `${count} ${count === 1 ? 'file' : 'files'}`;
const pageCount = (count: number) => `${count} ${count === 1 ? 'page' : 'pages'}`;

function SidesIcon() {
  return <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
    <rect x="3" y="3" width="12" height="14" rx="2.5" /><path d="M9 21h8.5a2.5 2.5 0 0 0 2.5-2.5V9" strokeDasharray="3 3" />
  </svg>;
}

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
  const [viewing, setViewing] = useState<File | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const active = useRef<AbortController | null>(null);
  const orderId = useRef<string | null>(null);
  const thumbs = useRef(new Set<string>());
  const { open, trial } = shop;
  const trialPrint = trial === 'active' || trial === 'expired';
  const submitLabel = trialPrint ? 'Print for free' : 'Review & pay';

  // Thumbnails are object URLs of files up to 100 MB: free them when the page goes away.
  useEffect(() => {
    const urls = thumbs.current;
    return () => urls.forEach(url => URL.revokeObjectURL(url));
  }, []);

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
      else if (files.length + additions.length >= MAX_ORDER_FILES) {
        issues.push(`Print up to ${MAX_ORDER_FILES} files in one order.`);
        break;
      } else additions.push({ id: crypto.randomUUID(), file });
    }
    setError(issues.join(' '));
    orderId.current = null;
    setFiles(prev => [...prev, ...additions]);
    for (const item of additions) {
      void inspectFile(item.file).then(preview => {
        if (preview.thumb) thumbs.current.add(preview.thumb);
        amend(item.id, { preview });
      });
    }
  }

  function removeFile(item: Selection) {
    orderId.current = null;
    if (item.preview?.thumb) {
      URL.revokeObjectURL(item.preview.thumb);
      thumbs.current.delete(item.preview.thumb);
    }
    setFiles(prev => prev.filter(file => file.id !== item.id));
    setError('');
  }

  function amend(id: string, update: Partial<Selection>) {
    setFiles(prev => prev.map(item => item.id === id ? { ...item, ...update } : item));
  }

  function choose<T>(set: (value: T) => void, value: T) {
    orderId.current = null;
    set(value);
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
  const filePages = files.map(item => item.pages ?? item.preview?.pages);
  const pagesKnown = files.length > 0 && filePages.every(pages => pages !== undefined);
  const totalPages = pagesKnown ? filePages.reduce<number>((sum, pages) => sum + (pages ?? 0), 0) * copies : 0;
  const estimate = pagesKnown && !trialPrint ? priceFor(shop.pricingTiers, mode, totalPages) : null;
  const estimatedTotal = estimate ? Math.round(totalPages * estimate.pricePerPage * 100) / 100 : null;
  const copiesNote = `${copies} ${copies === 1 ? 'copy' : 'copies'}${pagesKnown ? ` • ${pageCount(totalPages)} total` : ' of each file'}`;

  return (
    <CustomerPrintFrame shop={shop.name} stage={1} trialPrint={trialPrint}>
      <div className={styles.columns}>
        <section className={styles.card} aria-labelledby="files-heading">
          <div className={styles.cardHeader}>
            <h2 id="files-heading">{trialPrint ? 'Free trial print' : 'Your files'}</h2>
            {files.length > 0 && <span className={styles.count}>{count} added</span>}
          </div>
          {!open && <div className={styles.notice}>{trial === 'expired' ? 'This shop’s free trial has ended.' : 'This shop is not accepting orders right now.'}</div>}
          {files.length > 0 && (
            <ul className={styles.previewList}>
              {files.map(item => {
                const uploading = activity?.id === item.id && !item.receipt;
                const pages = item.pages ?? item.preview?.pages;
                const kind = item.preview?.label ?? '';
                return (
                  <li key={item.id} className={styles.previewCard} data-ready={!!item.receipt}>
                    <span className={styles.thumb} aria-hidden="true">
                      {item.preview?.thumb
                        // eslint-disable-next-line @next/next/no-img-element -- local object URL
                        ? <img src={item.preview.thumb} alt="" />
                        : item.preview ? (item.file.type.startsWith('image/') ? <FileImage size={22} /> : item.preview.kind === 'pdf' ? <FileText size={22} /> : <File size={22} />)
                        : <LoaderCircle size={18} className={styles.spinner} />}
                    </span>
                    <div className={styles.previewText}>
                      <strong title={item.file.name}>{item.file.name}</strong>
                      <small>
                        {pages ? pageCount(pages) : item.preview ? 'Pages counted after upload' : 'Reading…'}
                        {kind && ` • ${kind}`} • {fileSize(item.file.size)}
                      </small>
                      {uploading && item.percent !== undefined && (
                        <progress aria-label={`Upload progress for ${item.file.name}`} max={100} value={item.percent} />
                      )}
                      <div className={styles.previewActions}>
                        <button type="button" className={styles.viewButton} onClick={() => setViewing(item.file)}>
                          <Expand size={16} aria-hidden="true" /> View
                        </button>
                        <button type="button" className={styles.deleteButton} aria-label={`Remove ${item.file.name}`} disabled={busy}
                          onClick={() => removeFile(item)}><Trash2 size={17} /></button>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          <div className={styles.dropzone} data-dragging={dragging} data-compact={files.length > 0}
            onDragOver={event => { event.preventDefault(); if (!busy && open) setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={event => { event.preventDefault(); setDragging(false); addFiles(event.dataTransfer.files); }}>
            <Upload size={22} strokeWidth={1.8} className={styles.uploadIcon} aria-hidden="true" />
            <button type="button" className={styles.chooseButton} disabled={!open || busy} onClick={() => fileInput.current?.click()}>
              {files.length ? 'Add more files' : 'Choose files'}
            </button>
            {!files.length && <p className={styles.dropHelp}>PDF, Word, Excel, PowerPoint or photos · up to <strong>100 MB each</strong></p>}
            <input ref={fileInput} type="file" multiple accept={printFileAccept} hidden aria-label="Choose print files" onChange={event => {
              if (event.target.files) addFiles(event.target.files);
              event.target.value = '';
            }} />
          </div>
          {error && <p role="alert" className={styles.error}>{error}</p>}
        </section>

        <section className={`${styles.card} ${styles.optionsCard}`} aria-label="Print settings">
          <div className={styles.optionRow}>
            <span className={styles.optionIcon} data-tone="neutral"><Palette size={21} aria-hidden="true" /></span>
            <div className={styles.optionText} id="mode-label"><strong>Color mode</strong><small>Select print color</small></div>
            <div className={styles.segmented} role="radiogroup" aria-labelledby="mode-label">
              {(['BW', 'COLOR'] as const).map(value => (
                <button key={value} type="button" role="radio" aria-checked={mode === value} disabled={busy || !open}
                  onClick={() => choose(setMode, value)}>
                  {value === 'BW' ? 'B&W' : 'Color'}
                  {!trialPrint && <small>{rupees.format(price(value)).replace('.00', '')}</small>}
                </button>
              ))}
            </div>
          </div>
          {!trialPrint && bulkOffer(mode) && <p className={styles.bulkLine}>Bulk price: {bulkOffer(mode)}</p>}
          <div className={styles.optionRow}>
            <span className={styles.optionIcon} data-tone="blue"><SidesIcon /></span>
            <div className={styles.optionText} id="sides-label"><strong>Sides</strong><small>Single or double sided</small></div>
            <div className={styles.segmented} role="radiogroup" aria-labelledby="sides-label">
              {(['SINGLE', 'DOUBLE'] as const).map(value => (
                <button key={value} type="button" role="radio" aria-checked={sides === value} disabled={busy || !open}
                  onClick={() => choose(setSides, value)}>{value === 'SINGLE' ? '1-Sided' : '2-Sided'}</button>
              ))}
            </div>
          </div>
          <div className={styles.optionRow}>
            <span className={styles.optionIcon} data-tone="violet"><Copy size={20} aria-hidden="true" /></span>
            <div className={styles.optionText}><strong>Copies</strong><small>{copiesNote}</small></div>
            <div className={styles.stepper}>
              <button type="button" disabled={copies === 1 || busy || !open} aria-label="Remove one copy"
                onClick={() => choose(setCopies, Math.max(1, copies - 1))}><Minus size={18} /></button>
              <output aria-label="Copies">{copies}</output>
              <button type="button" data-primary disabled={copies >= MAX_COPIES || busy || !open} aria-label="Add one copy"
                onClick={() => choose(setCopies, copies + 1)}><Plus size={18} /></button>
            </div>
          </div>
        </section>
      </div>

      <p className={styles.privacy}><LockKeyhole size={14} /> Files are stored privately for this print order.</p>

      <div className={styles.pillDock}>
        {activity && <p className={styles.pillStatus} aria-live="polite">{activity.label} · keep this page open</p>}
        <div className={styles.payPill}>
          {busy && <button type="button" className={styles.pillCancel} aria-label="Stop upload" onClick={() => active.current?.abort()}><X size={18} /></button>}
          <button type="button" className={styles.pillPrimary} data-busy={busy || undefined} disabled={!files.length || busy || !open} onClick={submitOrder}>
            {busy ? <><LoaderCircle size={18} className={styles.spinner} /> Working…</>
              : <>{submitLabel}{estimatedTotal !== null && <span className={styles.pillAmount}>{rupees.format(estimatedTotal).replace(/\.00$/, '')}</span>}<ArrowRight size={18} /></>}
          </button>
        </div>
      </div>
      {viewing && <FilePreviewSheet file={viewing} onClose={() => setViewing(null)} />}
    </CustomerPrintFrame>
  );
}
