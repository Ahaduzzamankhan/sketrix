// PDF.js integration: loading PDFs, rendering page bitmaps for the viewer/export,
// and measuring page sizes. Used in both the Tauri app and the browser fallback.

import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { PDFDocumentProxy } from 'pdfjs-dist';

let workerConfigured = false;

function ensureWorker(): void {
  if (workerConfigured) return;
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  workerConfigured = true;
}

export interface PdfPageInfo {
  pageNumber: number;
  /** Page width in 96-dpi pixels. */
  width: number;
  /** Page height in 96-dpi pixels. */
  height: number;
  rotation: number;
}

const PDF_DPI_SCALE = 96 / 72;

export function dataUrlToBytes(dataUrl: string): Uint8Array {
  const comma = dataUrl.indexOf(',');
  const b64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

export async function loadPdfFromBytes(bytes: Uint8Array): Promise<PDFDocumentProxy> {
  ensureWorker();
  // PDF.js transfers the buffer to its worker, so always hand over a copy.
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false });
  return task.promise;
}

const pdfCache = new Map<string, PDFDocumentProxy>();
const pdfLoading = new Map<string, Promise<PDFDocumentProxy>>();

/** Load (and cache) a PDF stored as a document asset. */
export async function getPdfForAsset(assetId: string, dataUrl: string): Promise<PDFDocumentProxy> {
  const cached = pdfCache.get(assetId);
  if (cached) return cached;
  const pending = pdfLoading.get(assetId);
  if (pending) return pending;
  const promise = loadPdfFromBytes(dataUrlToBytes(dataUrl))
    .then((pdf) => {
      pdfCache.set(assetId, pdf);
      pdfLoading.delete(assetId);
      // Keep memory bounded: only the two most recent PDFs stay loaded.
      while (pdfCache.size > 2) {
        const oldest = pdfCache.keys().next().value as string | undefined;
        if (!oldest || oldest === assetId) break;
        const doc = pdfCache.get(oldest);
        pdfCache.delete(oldest);
        doc?.destroy().catch(() => undefined);
      }
      return pdf;
    })
    .catch((err) => {
      pdfLoading.delete(assetId);
      throw err;
    });
  pdfLoading.set(assetId, promise);
  return promise;
}

export async function getPdfPageInfo(pdf: PDFDocumentProxy, pageNumber: number): Promise<PdfPageInfo> {
  const page = await pdf.getPage(pageNumber);
  const vp = page.getViewport({ scale: PDF_DPI_SCALE });
  return { pageNumber, width: Math.round(vp.width), height: Math.round(vp.height), rotation: page.rotate || 0 };
}

/**
 * Render a PDF page into a new canvas that fits inside boxW x boxH (CSS pixels),
 * letterboxed and centered on white. The canvas is sized at devicePixelRatio for crisp zoom.
 */
export async function renderPdfPageBitmap(pdf: PDFDocumentProxy, pageNumber: number, boxW: number, boxH: number, pixelRatio = 1): Promise<HTMLCanvasElement> {
  const page = await pdf.getPage(pageNumber);
  const base = page.getViewport({ scale: 1 });
  const fit = Math.min(boxW / base.width, boxH / base.height);
  const scale = Math.max(0.1, fit * pixelRatio);
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(boxW * pixelRatio));
  canvas.height = Math.max(1, Math.round(boxH * pixelRatio));
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.save();
  ctx.translate(Math.round((canvas.width - viewport.width) / 2), Math.round((canvas.height - viewport.height) / 2));
  const renderTask = page.render({ canvasContext: ctx, viewport });
  await renderTask.promise;
  ctx.restore();
  return canvas;
}

/** Close and forget a cached PDF (e.g. when the document closes). */
export async function releasePdfAsset(assetId: string): Promise<void> {
  const pdf = pdfCache.get(assetId);
  pdfCache.delete(assetId);
  if (pdf) await pdf.destroy().catch(() => undefined);
}

export async function clearPdfCache(): Promise<void> {
  for (const key of [...pdfCache.keys()]) await releasePdfAsset(key);
}
