'use client';

import { useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { LoaderCircle, X } from 'lucide-react';
import { drawPdfPage, openPdf, previewKind } from '@/lib/local-preview';
import styles from './customer-print.module.css';

/** Full-screen view of a file the customer picked, before it is uploaded. */
export default function FilePreviewSheet({ file, onClose }: { file: File; onClose: () => void }) {
  const kind = previewKind(file);
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    const { overflow } = document.body.style;
    document.body.style.overflow = 'hidden';
    // No close() here: it fires `close`, which would dismiss the sheet when effects re-run.
    // Unmounting removes the dialog, which ends its modal state anyway.
    return () => { document.body.style.overflow = overflow; };
  }, []);

  return (
    <dialog ref={dialog} className={styles.viewer} aria-label={`Preview of ${file.name}`} onClose={onClose}
      onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
      <header className={styles.viewerBar}>
        <strong title={file.name}>{file.name}</strong>
        <button type="button" className={styles.viewerClose} aria-label="Close preview" onClick={onClose}><X size={20} /></button>
      </header>
      <div className={styles.viewerBody}>
        {kind === 'pdf' ? <PdfPages file={file} /> : kind === 'image' ? <ImageView file={file} /> :
          <p className={styles.viewerNote}>Word, Excel and PowerPoint files can’t be previewed on the phone. The shop prints them as they look in Office.</p>}
      </div>
    </dialog>
  );
}

function ImageView({ file }: { file: File }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const next = URL.createObjectURL(file);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the URL belongs to this mounted file
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file]);
  // eslint-disable-next-line @next/next/no-img-element -- a local object URL, not an optimisable asset
  return url ? <img className={styles.viewerPage} src={url} alt={file.name} /> : null;
}

function PdfPages({ file }: { file: File }) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current: PDFDocumentProxy | undefined;
    let cancelled = false;
    openPdf(file).then(opened => {
      current = opened;
      if (cancelled) void opened.loadingTask.destroy();
      else setDoc(opened);
    }).catch(() => { if (!cancelled) setFailed(true); });
    return () => {
      cancelled = true;
      void current?.loadingTask.destroy();
    };
  }, [file]);

  if (failed) return <p className={styles.viewerNote}>This PDF can’t be previewed here, but the shop can still print it.</p>;
  if (!doc) return <p className={styles.viewerNote}><LoaderCircle size={18} className={styles.spinner} /> Opening…</p>;
  return <>{Array.from({ length: doc.numPages }, (_, index) => (
    <PdfPage key={index} doc={doc} number={index + 1} total={doc.numPages} />
  ))}</>;
}

/** Draws its page only once it scrolls near the screen, so long PDFs stay light. */
function PdfPage({ doc, number, total }: { doc: PDFDocumentProxy; number: number; total: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      void drawPdfPage(doc, number, element, Math.min(element.parentElement?.clientWidth ?? 600, 900)).catch(() => {});
    }, { rootMargin: '600px 0px' });
    observer.observe(element);
    return () => observer.disconnect();
  }, [doc, number]);
  return (
    <figure className={styles.viewerFigure}>
      <canvas ref={canvas} className={styles.viewerPage} aria-label={`Page ${number} of ${total}`} />
      <figcaption>Page {number} of {total}</figcaption>
    </figure>
  );
}
