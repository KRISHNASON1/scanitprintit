'use client';

// Previews of print files on the customer's own phone, before anything is uploaded.
// PDFs are drawn with pdf.js (mobile browsers can't show PDFs inline reliably);
// images use the file itself. Office files are only counted after the server converts them.

import type { PDFDocumentProxy } from 'pdfjs-dist';
import { fileExtension, officeFileExtension } from './print-formats';

export type PreviewKind = 'pdf' | 'image' | 'office';
export type LocalPreview = { kind: PreviewKind; label: string; pages?: number; thumb?: string; failed?: boolean };

// The normal build only runs in the newest browsers. This one includes what older phones are missing.
type PdfJs = typeof import('pdfjs-dist/legacy/build/pdf.mjs');
let pdfjs: Promise<PdfJs> | undefined;
// Larger PDFs are read whole into memory by pdf.js: leave those for the server to count.
const maxPreviewBytes = 30_000_000;
// One file at a time, so picking many PDFs doesn't stall a budget phone.
let queue: Promise<unknown> = Promise.resolve();

function loadPdfJs() {
  pdfjs ??= import('pdfjs-dist/legacy/build/pdf.mjs').then(lib => {
    lib.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/legacy/build/pdf.worker.min.mjs', import.meta.url).toString();
    return lib;
  }).catch(error => {
    pdfjs = undefined;
    throw error;
  });
  return pdfjs;
}

export function previewKind(file: File): PreviewKind {
  if (officeFileExtension(file.name)) return 'office';
  return fileExtension(file.name) === 'pdf' ? 'pdf' : 'image';
}

export function previewLabel(file: File) {
  const extension = fileExtension(file.name);
  return extension === 'jpeg' ? 'JPG' : extension.toUpperCase();
}

export async function openPdf(file: File): Promise<PDFDocumentProxy> {
  const lib = await loadPdfJs();
  return lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
}

/** Draws one page of a PDF into a canvas `width` CSS pixels wide. */
export async function drawPdfPage(doc: PDFDocumentProxy, pageNumber: number, canvas: HTMLCanvasElement, width: number) {
  const page = await doc.getPage(pageNumber);
  const base = page.getViewport({ scale: 1 });
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const viewport = page.getViewport({ scale: (width / base.width) * ratio });
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  canvas.style.aspectRatio = `${viewport.width} / ${viewport.height}`;
  await page.render({ canvas, viewport }).promise;
  page.cleanup();
}

/** Page count and a small first-page thumbnail (an object URL the caller must revoke). */
export async function inspectFile(file: File): Promise<LocalPreview> {
  const kind = previewKind(file);
  const label = previewLabel(file);
  if (kind === 'office') return { kind, label };
  if (kind === 'image') return { kind, label, pages: 1, thumb: URL.createObjectURL(file) };
  if (file.size > maxPreviewBytes) return { kind, label, failed: true };
  const turn = queue.then(() => inspectPdf(file, label));
  queue = turn.catch(() => {});
  return turn;
}

async function inspectPdf(file: File, label: string): Promise<LocalPreview> {
  const kind = 'pdf';
  let doc: PDFDocumentProxy | undefined;
  try {
    doc = await openPdf(file);
    const canvas = document.createElement('canvas');
    await drawPdfPage(doc, 1, canvas, 120);
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', .82));
    return { kind, label, pages: doc.numPages, thumb: blob ? URL.createObjectURL(blob) : undefined };
  } catch {
    // A protected or unusual PDF: the server still counts its pages after upload.
    return { kind, label, failed: true };
  } finally {
    void doc?.loadingTask.destroy();
  }
}
