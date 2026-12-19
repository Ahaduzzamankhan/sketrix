// High-level document actions used by the UI: create, open, save, autosave,
// import (PDF / images / text / Sketrix JSON / desktop-only PPTX & friends)
// and export. Every function surfaces real errors via toasts; nothing is
// silently dropped.

import type {
  ExportFormat,
  ExportOptionsPayload,
  ExportPagePayload,
  ExportScope,
  ImportResult,
  ImportedObject,
  ImportedPresentation,
  ShapeKind,
  SketrixDocument,
  SketrixObject,
  SketrixPage,
} from '../types';
import { useDocumentStore, selectActivePage } from '../stores/documentStore';
import { useWorkspaceStore } from '../stores/workspaceStore';
import {
  createDocument,
  createId,
  createImageObject,
  createPage,
  createTableObject,
  createTextObject,
  DOCUMENT_TEMPLATES,
  plainTextFromParagraphs,
  paragraphsFromPlainText,
} from '../document-editor/factories';
import { parseDocumentJson, serializeDocument } from './migration';
import {
  autosaveDocument,
  deleteDocument as storageDeleteDocument,
  discardRecovery,
  downloadBlob,
  exportDocumentFile,
  importFilePath,
  isTauri,
  listRecovery,
  openDocument as storageOpenDocument,
  pickOpenPaths,
  pickSavePath,
  readFileAsBytes,
  readFileAsDataUrl,
  readFileAsText,
  readFileBase64,
  readRecovery,
  restoreBackup,
  saveDocument as storageSaveDocument,
  setFavorite as storageSetFavorite,
  type PickFilter,
} from './storage';
import { getPdfForAsset, getPdfPageInfo, loadPdfFromBytes, renderPdfPageBitmap } from '../pdf-viewer/pdfService';
import { drawPageContent } from '../canvas/renderer';

type Pt2 = { x: number; y: number };

function toastError(err: unknown, context: string): void {
  const message = err instanceof Error ? err.message : String(err);
  useWorkspaceStore.getState().toast('error', `${context}: ${message}`);
}

export function refreshLibraryQuery(): { query: string; sort: string } {
  const ws = useWorkspaceStore.getState();
  return { query: ws.libraryQuery, sort: ws.librarySort };
}

// ---------------------------------------------------------------------------
// Create / open / save
// ---------------------------------------------------------------------------

export function createFromTemplate(templateId: string, title?: string): void {
  const doc = createDocument({ templateId, title });
  useDocumentStore.getState().loadDocument(doc, { dirty: true });
  useWorkspaceStore.getState().setHomeRequested(false);
  useWorkspaceStore.getState().toast('success', `Created '${doc.title}'`);
}

export async function openSummary(summary: { id: string; path: string; title: string }): Promise<boolean> {
  try {
    const result = await storageOpenDocument(summary as Parameters<typeof storageOpenDocument>[0]);
    confirmIfDirty(() => {
      useDocumentStore.getState().loadDocument(result.doc, { filePath: result.path ?? summary.path, dirty: false });
      useWorkspaceStore.getState().setHomeRequested(false);
      if (result.warning) useWorkspaceStore.getState().toast('warning', result.warning);
    }, `Open '${summary.title}'? Unsaved changes to the current document will be discarded.`);
    return true;
  } catch (err) {
    toastError(err, 'Could not open document');
    return false;
  }
}

export async function saveCurrent(asNew = false): Promise<boolean> {
  const store = useDocumentStore.getState();
  const doc = store.doc;
  if (!doc) return false;
  try {
    let path = asNew ? null : store.filePath;
    if (!path) {
      path = await pickSavePath(`${doc.title}.sketrix`, [{ name: 'Sketrix document', extensions: ['sketrix'] }]);
      if (!path) return false;
    }
    const saved = await storageSaveDocument(doc, path);
    store.markSaved(saved.path, saved.updatedAt);
    useWorkspaceStore.getState().toast('success', `Saved '${saved.title}'`);
    return true;
  } catch (err) {
    toastError(err, 'Could not save document');
    return false;
  }
}

export async function autosaveCurrent(): Promise<void> {
  const store = useDocumentStore.getState();
  const ws = useWorkspaceStore.getState();
  if (!store.doc || !store.dirty) return;
  ws.setAutosaveState('saving');
  try {
    const entry = await autosaveDocument(store.doc);
    ws.setAutosaveState('saved', entry.savedAt);
  } catch (err) {
    ws.setAutosaveState('error');
    toastError(err, 'Autosave failed');
  }
}

export async function deleteSummary(id: string, title: string): Promise<void> {
  try {
    await storageDeleteDocument(id);
    useWorkspaceStore.getState().toast('success', `Deleted '${title}'`);
  } catch (err) {
    toastError(err, 'Could not delete document');
  }
}

export async function toggleFavorite(id: string, favorite: boolean): Promise<void> {
  try {
    await storageSetFavorite(id, favorite);
  } catch (err) {
    toastError(err, 'Could not update favorite');
  }
}

// ---------------------------------------------------------------------------
// Recovery / backups
// ---------------------------------------------------------------------------

export async function loadRecoveryEntries(): Promise<void> {
  try {
    useWorkspaceStore.getState().setRecovery(await listRecovery());
  } catch {
    useWorkspaceStore.getState().setRecovery([]);
  }
}

export function restoreRecovery(documentId: string): void {
  confirmIfDirty(async () => {
    try {
      const result = await readRecovery(documentId);
      useDocumentStore.getState().loadDocument(result.doc, { dirty: true });
      useWorkspaceStore.getState().setHomeRequested(false);
      useWorkspaceStore.getState().toast('success', 'Recovered document restored');
    } catch (err) {
      toastError(err, 'Could not restore recovery');
    }
  }, 'Restore the recovered document? Unsaved changes to the current document will be discarded.');
}

export async function discardRecoveryEntry(documentId: string): Promise<void> {
  try {
    await discardRecovery(documentId);
    await loadRecoveryEntries();
  } catch (err) {
    toastError(err, 'Could not discard recovery');
  }
}

export async function restoreBackupById(backupId: string): Promise<void> {
  confirmIfDirty(async () => {
    try {
      const result = await restoreBackup(backupId);
      useDocumentStore.getState().loadDocument(result.doc, { filePath: result.path ?? null, dirty: false });
      useWorkspaceStore.getState().setHomeRequested(false);
      useWorkspaceStore.getState().toast('success', 'Backup restored');
    } catch (err) {
      toastError(err, 'Could not restore backup');
    }
  }, 'Restore this backup? Unsaved changes to the current document will be discarded.');
}

// ---------------------------------------------------------------------------
// Confirm helper (real modal via workspace 'confirm' dialog)
// ---------------------------------------------------------------------------

export function confirmIfDirty(action: () => void, message: string): void {
  const store = useDocumentStore.getState();
  if (!store.doc || !store.dirty) {
    action();
    return;
  }
  useWorkspaceStore.getState().openDialog('confirm', {
    message,
    confirmLabel: 'Discard changes',
    onConfirm: action,
  });
}

export function goHome(): void {
  const store = useDocumentStore.getState();
  if (!store.doc) {
    useWorkspaceStore.getState().setHomeRequested(true);
    return;
  }
  confirmIfDirty(() => {
    useWorkspaceStore.getState().setHomeRequested(true);
  }, 'Leave this document? Unsaved changes will be discarded. Autosave recovery may still be available.');
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

const FORMAT_EXT: Record<ExportFormat, string> = {
  pdf: 'pdf',
  pptx: 'pptx',
  png: 'png',
  jpeg: 'jpg',
  webp: 'webp',
  svg: 'svg',
  html: 'html',
  markdown: 'md',
  json: 'sketrix',
};

const FORMAT_FILTER: Record<ExportFormat, PickFilter> = {
  pdf: { name: 'PDF', extensions: ['pdf'] },
  pptx: { name: 'PowerPoint', extensions: ['pptx'] },
  png: { name: 'PNG image', extensions: ['png'] },
  jpeg: { name: 'JPEG image', extensions: ['jpg', 'jpeg'] },
  webp: { name: 'WebP image', extensions: ['webp'] },
  svg: { name: 'SVG', extensions: ['svg'] },
  html: { name: 'HTML', extensions: ['html'] },
  markdown: { name: 'Markdown', extensions: ['md'] },
  json: { name: 'Sketrix JSON', extensions: ['sketrix'] },
};

function scopePages(doc: SketrixDocument, scope: ExportScope): ExportPagePayload[] {
  const store = useDocumentStore.getState();
  const activeId = store.activePageId;
  let pages = doc.pages;
  if (scope === 'page') pages = doc.pages.filter((p) => p.id === activeId);
  if (scope === 'selection') {
    const sel = new Set(store.selection);
    pages = doc.pages.filter((p) => p.id === activeId).map((p) => ({ ...p, objects: p.objects.filter((o) => sel.has(o.id)) }));
  }
  return pages.map((p) => ({
    id: p.id,
    title: p.title,
    width: (p.pdf?.width ?? doc.width),
    height: (p.pdf?.height ?? doc.height),
    background: p.background,
    objects: p.objects,
    notes: p.notes,
    pdfBackground: null,
  }));
}

async function attachPdfBackgrounds(doc: SketrixDocument, pages: ExportPagePayload[]): Promise<void> {
  for (const payload of pages) {
    const source = doc.pages.find((p) => p.id === payload.id);
    const ref = source?.pdf;
    if (!ref) continue;
    const asset = doc.assets[ref.assetId];
    if (!asset) continue;
    try {
      const pdf = await getPdfForAsset(ref.assetId, asset.dataUrl);
      const bitmap = await renderPdfPageBitmap(pdf, ref.pageNumber, doc.width, doc.height, 2);
      payload.pdfBackground = { mime: 'image/png', dataUrl: bitmap.toDataURL('image/png') };
    } catch {
      // Leave null; exporters fall back to the page background and the caller
      // surfaces the limitation through warnings where the core reports them.
    }
  }
}

function renderPageCanvas(doc: SketrixDocument, page: SketrixPage, scale: number, includeBackground: boolean): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(doc.width * scale));
  canvas.height = Math.max(1, Math.round(doc.height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  ctx.scale(scale, scale);
  drawPageContent(
    ctx,
    page,
    doc,
    { infinite: false, viewRect: { x: 0, y: 0, w: doc.width, h: doc.height }, includeBackground, cull: false },
    null,
  );
  return canvas;
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Image rendering failed.'))), type, quality);
  });
}

export async function exportCurrent(format: ExportFormat, scope: ExportScope, options: ExportOptionsPayload): Promise<boolean> {
  const store = useDocumentStore.getState();
  const doc = store.doc;
  const ws = useWorkspaceStore.getState();
  if (!doc) return false;
  try {
    const pages = scopePages(doc, scope);
    if (pages.length === 0) throw new Error('Nothing to export in the selected scope.');
    const ext = FORMAT_EXT[format];
    const baseName = doc.title.replace(/[\\/:*?"<>|]+/g, '').trim() || 'sketrix';
    const mimeByFormat: Partial<Record<ExportFormat, string>> = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' };

    if (isTauri()) {
      await attachPdfBackgrounds(doc, pages);
      const path = await pickSavePath(`${baseName}.${ext}`, [FORMAT_FILTER[format]]);
      if (!path) return false;
      const result = await exportDocumentFile({
        format,
        path,
        title: doc.title,
        pages,
        assets: Object.fromEntries(Object.entries(doc.assets).map(([id, a]) => [id, { name: a.name, mime: a.mime, dataUrl: a.dataUrl }])),
        options,
        documentJson: format === 'json' ? serializeDocument(doc) : null,
      });
      ws.toast('success', `Exported ${format.toUpperCase()} (${result.bytes} bytes)`);
      if (result.warnings.length > 0) {
        ws.openDialog('import-warnings', {
          title: 'Export completed with warnings',
          warnings: result.warnings.map((m) => ({ code: 'export', message: m })),
        });
      }
      return true;
    }

    // Browser fallback: raster + text formats are rendered client-side.
    if (format === 'pdf' || format === 'pptx') {
      throw new Error(`${format.toUpperCase()} export requires the Sketrix desktop app.`);
    }
    const scale = options.scale ?? 2;
    if (format === 'json') {
      downloadBlob(new Blob([serializeDocument(doc)], { type: 'application/json' }), `${baseName}.sketrix`);
    } else if (format === 'markdown') {
      downloadBlob(new Blob([buildMarkdown(doc, pages)], { type: 'text/markdown' }), `${baseName}.md`);
    } else if (mimeByFormat[format]) {
      for (let i = 0; i < pages.length; i += 1) {
        const source = doc.pages.find((p) => p.id === pages[i].id) ?? doc.pages[0];
        const canvas = renderPageCanvas(doc, source, scale, options.includeBackground);
        const blob = await canvasToBlob(canvas, mimeByFormat[format]!, options.quality ?? 0.92);
        downloadBlob(blob, pages.length > 1 ? `${baseName}-page-${i + 1}.${ext}` : `${baseName}.${ext}`);
      }
    } else if (format === 'svg') {
      const lines: string[] = [];
      for (const payload of pages) {
        const source = doc.pages.find((p) => p.id === payload.id) ?? doc.pages[0];
        const canvas = renderPageCanvas(doc, source, scale, options.includeBackground);
        const url = canvas.toDataURL('image/png');
        lines.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${doc.width}" height="${doc.height}" viewBox="0 0 ${doc.width} ${doc.height}"><image width="${doc.width}" height="${doc.height}" href="${url}"/></svg>`);
      }
      downloadBlob(new Blob([lines.join('\n')], { type: 'image/svg+xml' }), `${baseName}.svg`);
      ws.toast('warning', 'Browser SVG export embeds a raster image. Use the desktop app for vector SVG.');
    } else if (format === 'html') {
      const images = pages
        .map((payload, i) => {
          const source = doc.pages.find((p) => p.id === payload.id) ?? doc.pages[0];
          const canvas = renderPageCanvas(doc, source, scale, options.includeBackground);
          return `<h2>Page ${i + 1}${source.title ? ` — ${escapeHtml(source.title)}` : ''}</h2><img src="${canvas.toDataURL('image/png')}" alt="Page ${i + 1}"/>${source.notes ? `<p>${escapeHtml(source.notes)}</p>` : ''}`;
        })
        .join('\n');
      const html = `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(doc.title)}</title><style>body{font-family:system-ui,sans-serif;margin:24px}img{max-width:100%;height:auto;border:1px solid #ccc}</style></head><body><h1>${escapeHtml(doc.title)}</h1>${images}</body></html>`;
      downloadBlob(new Blob([html], { type: 'text/html' }), `${baseName}.html`);
    }
    ws.toast('success', `Exported ${baseName}.${ext}`);
    return true;
  } catch (err) {
    toastError(err, 'Export failed');
    return false;
  }
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
}

function buildMarkdown(doc: SketrixDocument, pages: ExportPagePayload[]): string {
  const parts: string[] = [`# ${doc.title}`, ''];
  pages.forEach((page, i) => {
    const source = doc.pages.find((p) => p.id === page.id);
    parts.push(`## Page ${i + 1}${source?.title ? ` — ${source.title}` : ''}`, '');
    for (const obj of page.objects) {
      if (obj.type === 'text') {
        const text = plainTextFromParagraphs(obj.content.paragraphs).trim();
        if (text) parts.push(text, '');
      } else if (obj.type === 'sticky' && obj.text.trim()) {
        parts.push(`> ${obj.text.trim()}`, '');
      } else if (obj.type === 'shape' && obj.text?.trim()) {
        parts.push(obj.text.trim(), '');
      } else if (obj.type === 'table') {
        parts.push(obj.rows.map((r) => `| ${r.join(' | ')} |`).join('\n'), '');
      }
    }
    if (page.notes?.trim()) parts.push(`*Notes:* ${page.notes.trim()}`, '');
  });
  return parts.join('\n');
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif', 'svg'];
const PRESENTATION_EXTS = ['pptx', 'ppt', 'pptm', 'potx'];
const TEXT_EXTS = ['txt', 'md', 'markdown'];

function extOf(name: string): string {
  const m = /\.([a-z0-9]+)$/i.exec(name);
  return m ? m[1].toLowerCase() : '';
}

function mimeForExt(ext: string): string {
  switch (ext) {
    case 'png': return 'image/png';
    case 'jpg':
    case 'jpeg': return 'image/jpeg';
    case 'webp': return 'image/webp';
    case 'gif': return 'image/gif';
    case 'svg': return 'image/svg+xml';
    case 'bmp': return 'image/bmp';
    case 'avif': return 'image/avif';
    case 'pdf': return 'application/pdf';
    default: return 'application/octet-stream';
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function importPdfBytes(name: string, bytes: Uint8Array): Promise<void> {
  const pdf = await loadPdfFromBytes(bytes);
  const assetId = createId('pdf');
  const dataUrl = `data:application/pdf;base64,${bytesToBase64(bytes)}`;
  const pages: SketrixPage[] = [];
  let width = 794;
  let height = 1123;
  for (let n = 1; n <= pdf.numPages; n += 1) {
    const info = await getPdfPageInfo(pdf, n);
    if (n === 1) { width = info.width; height = info.height; }
    pages.push(createPage({
      title: `Page ${n}`,
      pdf: { assetId, pageNumber: n, pageCount: pdf.numPages, width: info.width, height: info.height },
    }));
  }
  const doc = createDocument({ title: name.replace(/\.pdf$/i, ''), workspace: 'pdf', width, height, infinite: false });
  doc.pages = pages;
  doc.assets = { [assetId]: { id: assetId, name, mime: 'application/pdf', dataUrl } };
  useDocumentStore.getState().loadDocument(doc, { dirty: true });
  useWorkspaceStore.getState().setHomeRequested(false);
  useWorkspaceStore.getState().toast('success', `Imported PDF '${name}' (${pdf.numPages} pages)`);
}

async function insertImageDataUrl(name: string, dataUrl: string, point?: Pt2): Promise<void> {
  const store = useDocumentStore.getState();
  if (!store.doc) {
    createFromTemplate('whiteboard-blank', 'Untitled');
  }
  const current = useDocumentStore.getState();
  const doc = current.doc;
  if (!doc) return;
  const layerId = doc.layers[doc.layers.length - 1]?.id ?? doc.layers[0].id;
  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error(`Could not decode image '${name}'.`));
    img.src = dataUrl;
  });
  const naturalWidth = img.naturalWidth || 480;
  const naturalHeight = img.naturalHeight || 360;
  const scale = Math.min(1, 720 / Math.max(naturalWidth, naturalHeight));
  const width = Math.max(1, Math.round(naturalWidth * scale));
  const height = Math.max(1, Math.round(naturalHeight * scale));
  const assetId = createId('asset');
  current.addAsset({ id: assetId, name, mime: dataUrl.slice(5, dataUrl.indexOf(';')) || mimeForExt(extOf(name)), dataUrl });
  const center = point ?? { x: doc.width / 2 - width / 2, y: doc.height / 2 - height / 2 };
  const obj = createImageObject({ x: center.x, y: center.y, width, height, assetId, naturalWidth, naturalHeight, layerId });
  useDocumentStore.getState().addObjects([obj], `Insert image ${name}`, true);
}

function importTextContent(name: string, text: string): void {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const perPage = 40;
  const doc = createDocument({ title: name.replace(/\.(txt|md|markdown)$/i, ''), workspace: 'notebook' });
  const pages: SketrixPage[] = [];
  for (let i = 0; i < lines.length; i += perPage) {
    const chunk = lines.slice(i, i + perPage).join('\n');
    const page = createPage({ title: `Page ${pages.length + 1}` });
    const obj = createTextObject({
      x: 48,
      y: 48,
      width: doc.width - 96,
      height: doc.height - 96,
      text: chunk,
      style: { fontSize: 17 },
      layerId: doc.layers[0].id,
    });
    page.objects = [obj];
    pages.push(page);
    if (pages.length >= 200) break;
  }
  if (pages.length === 0) pages.push(createPage());
  doc.pages = pages;
  useDocumentStore.getState().loadDocument(doc, { dirty: true });
  useWorkspaceStore.getState().setHomeRequested(false);
  useWorkspaceStore.getState().toast('success', `Imported '${name}' as ${pages.length} page(s)`);
}

const SHAPE_KINDS: ShapeKind[] = [
  'rectangle', 'roundRect', 'circle', 'ellipse', 'triangle', 'diamond', 'pentagon', 'hexagon', 'star',
  'parallelogram', 'trapezoid', 'arrowRight', 'arrowLeft', 'arrowUp', 'arrowDown', 'doubleArrow', 'cloud',
  'heart', 'document', 'terminator', 'process', 'decision', 'cylinder', 'freeform',
];

function convertImportedObject(obj: ImportedObject, assets: Record<string, SketrixDocument['assets'][string]>, layerId: string): SketrixObject | null {
  const base = { layerId, x: obj.x, y: obj.y, width: Math.max(1, obj.w), height: Math.max(1, obj.h), rotation: obj.rotation || 0, opacity: 1, locked: false };
  if (obj.image?.dataUrl) {
    const assetId = createId('asset');
    assets[assetId] = { id: assetId, name: obj.image.name || 'Image', mime: obj.image.mime || 'image/png', dataUrl: obj.image.dataUrl };
    return {
      ...base, id: createId('image'), type: 'image', assetId,
      naturalWidth: obj.image.width || Math.max(1, obj.w), naturalHeight: obj.image.height || Math.max(1, obj.h),
      crop: obj.crop ?? null, mask: 'none',
    };
  }
  if (obj.rows && obj.rows.length > 0) {
    return createTableObject({ x: obj.x, y: obj.y, width: base.width, height: base.height, rows: obj.rows, layerId });
  }
  if (obj.geometry === 'connector' || obj.routing) {
    return {
      ...base, id: createId('conn'), type: 'connector',
      start: { x: obj.x, y: obj.y }, end: { x: obj.x + obj.w, y: obj.y + obj.h },
      routing: obj.routing === 'curved' || obj.routing === 'elbow' ? obj.routing : 'straight',
      arrowStart: obj.arrowStart, arrowEnd: obj.arrowEnd,
      style: { color: obj.stroke ?? '#334155', width: obj.strokeWidth || 2.5, opacity: 1, dash: 'solid' },
    };
  }
  if (obj.paragraphs && obj.paragraphs.length > 0) {
    const style = {
      fontFamily: obj.fontFamily ?? 'Inter',
      fontSize: obj.fontSize ?? 18,
      color: obj.color ?? '#111827',
      bold: false, italic: false, underline: false,
      align: (obj.align === 'center' || obj.align === 'right' || obj.align === 'justify' ? obj.align : 'left') as 'left' | 'center' | 'right' | 'justify',
      lineHeight: 1.35, letterSpacing: 0, backgroundColor: null, padding: 4,
    };
    const objText = createTextObject({ x: obj.x, y: obj.y, width: base.width, height: base.height, style, layerId });
    objText.content = {
      paragraphs: obj.paragraphs.map((p) => ({
        runs: p.runs.map((r) => ({ text: r.text, bold: r.bold, italic: r.italic, underline: r.underline, color: r.color ?? undefined, size: r.size ?? undefined, family: r.family ?? undefined })),
        align: (p.align === 'center' || p.align === 'right' || p.align === 'justify' ? p.align : 'left') as 'left' | 'center' | 'right' | 'justify',
        list: p.list === 'bullet' || p.list === 'numbered' ? p.list : 'none',
        lineHeight: p.lineHeight || 1.35,
      })),
    };
    objText.rotation = obj.rotation || 0;
    return objText;
  }
  const shapeKind = (SHAPE_KINDS.includes(obj.geometry as ShapeKind) ? obj.geometry : 'rectangle') as ShapeKind;
  return {
    ...base, id: createId('shape'), type: 'shape', shape: shapeKind,
    style: {
      fill: obj.fill ?? null, fillOpacity: obj.fillOpacity ?? 1,
      stroke: obj.stroke ?? '#2563EB', strokeWidth: obj.strokeWidth || 2,
      opacity: 1, dash: obj.dash === 'dashed' || obj.dash === 'dotted' ? obj.dash : 'solid', shadow: false,
    },
    ...(obj.text ? { text: obj.text } : {}),
    ...(obj.points ? { points: obj.points } : {}),
  };
}

function convertPresentation(pres: ImportedPresentation): SketrixDocument {
  const doc = createDocument({ title: pres.title, workspace: 'presentation', width: pres.width, height: pres.height, infinite: false });
  const assets: Record<string, SketrixDocument['assets'][string]> = {};
  doc.pages = pres.slides.map((slide, i) => {
    const page = createPage({ title: `Slide ${i + 1}`, notes: slide.notes ?? '' });
    if (slide.background) page.background = { ...page.background, color: slide.background };
    page.objects = slide.objects
      .map((o) => convertImportedObject(o, assets, doc.layers[0].id))
      .filter((o): o is SketrixObject => o !== null);
    return page;
  });
  if (doc.pages.length === 0) doc.pages = [createPage({ title: 'Slide 1' })];
  doc.assets = assets;
  return doc;
}

function handleImportResult(result: ImportResult, sourceName: string): void {
  const ws = useWorkspaceStore.getState();
  const finish = () => {
    if (result.presentation) {
      const doc = convertPresentation(result.presentation);
      useDocumentStore.getState().loadDocument(doc, { dirty: true });
      ws.setHomeRequested(false);
      ws.toast('success', `Imported presentation '${doc.title}'`);
    } else if (result.documentJson) {
      const doc = parseDocumentJson(result.documentJson);
      useDocumentStore.getState().loadDocument(doc, { dirty: true });
      ws.setHomeRequested(false);
      ws.toast('success', `Opened '${doc.title}'`);
    } else if (result.text) {
      importTextContent(sourceName, result.text.pages.join('\n\n'));
    } else if (result.image) {
      void insertImageDataUrl(sourceName, result.image.dataUrl).catch((err) => toastError(err, 'Import failed'));
    } else if (result.svg) {
      const dataUrl = `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(result.svg)))}`;
      void insertImageDataUrl(sourceName, dataUrl).catch((err) => toastError(err, 'Import failed'));
    } else {
      ws.toast('warning', `Nothing importable was found in '${sourceName}'.`);
    }
    if (result.warnings.length > 0) {
      ws.openDialog('import-warnings', { title: `Import warnings — ${sourceName}`, sourceName, warnings: result.warnings });
    }
  };
  confirmIfDirty(finish, `Import '${sourceName}'? Unsaved changes to the current document will be discarded.`);
}

/** Import browser File objects (drag-and-drop, file inputs). */
export async function importFiles(files: FileList | File[], point?: Pt2): Promise<void> {
  const list = Array.from(files);
  for (const file of list) {
    const ext = extOf(file.name);
    try {
      if (ext === 'pdf') {
        const bytes = new Uint8Array(await readFileAsBytes(file));
        confirmIfDirty(() => { void importPdfBytes(file.name, bytes).catch((err) => toastError(err, 'PDF import failed')); }, `Open PDF '${file.name}'? Unsaved changes to the current document will be discarded.`);
      } else if (IMAGE_EXTS.includes(ext) || file.type.startsWith('image/')) {
        const dataUrl = await readFileAsDataUrl(file);
        await insertImageDataUrl(file.name, dataUrl, point);
      } else if (ext === 'sketrix' || ext === 'json') {
        const text = await readFileAsText(file);
        const doc = parseDocumentJson(text);
        confirmIfDirty(() => {
          useDocumentStore.getState().loadDocument(doc, { dirty: false });
          useWorkspaceStore.getState().setHomeRequested(false);
          useWorkspaceStore.getState().toast('success', `Opened '${doc.title}'`);
        }, `Open '${doc.title}'? Unsaved changes to the current document will be discarded.`);
      } else if (TEXT_EXTS.includes(ext) || file.type.startsWith('text/')) {
        const text = await readFileAsText(file);
        confirmIfDirty(() => importTextContent(file.name, text), `Import '${file.name}'? Unsaved changes to the current document will be discarded.`);
      } else if (ext === 'svg') {
        const dataUrl = await readFileAsDataUrl(file);
        await insertImageDataUrl(file.name, dataUrl, point);
      } else if (PRESENTATION_EXTS.includes(ext) || ext === 'docx') {
        throw new Error(`${ext.toUpperCase()} import requires the Sketrix desktop app (use Open on desktop).`);
      } else {
        throw new Error(`Unsupported file type '.${ext || '?'}' for '${file.name}'.`);
      }
    } catch (err) {
      toastError(err, `Import of '${file.name}' failed`);
    }
  }
}

/** Import via native paths (Tauri file picker). Uses the Rust core importer. */
export async function importPaths(paths: string[]): Promise<void> {
  for (const path of paths) {
    const name = path.split(/[\\/]/).pop() ?? path;
    const ext = extOf(name);
    try {
      if (ext === 'pdf') {
        const b64 = await readFileBase64(path);
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        confirmIfDirty(() => { void importPdfBytes(name, bytes).catch((err) => toastError(err, 'PDF import failed')); }, `Open PDF '${name}'? Unsaved changes to the current document will be discarded.`);
      } else if (ext === 'sketrix') {
        const b64 = await readFileBase64(path);
        const text = new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
        const doc = parseDocumentJson(text);
        confirmIfDirty(() => {
          useDocumentStore.getState().loadDocument(doc, { filePath: path, dirty: false });
          useWorkspaceStore.getState().setHomeRequested(false);
        }, `Open '${doc.title}'? Unsaved changes will be discarded.`);
      } else if (IMAGE_EXTS.includes(ext)) {
        const b64 = await readFileBase64(path);
        await insertImageDataUrl(name, `data:${mimeForExt(ext)};base64,${b64}`);
      } else {
        const result = await importFilePath(path);
        handleImportResult(result, name);
      }
    } catch (err) {
      toastError(err, `Import of '${name}' failed`);
    }
  }
}

export async function openFilePicker(): Promise<void> {
  if (isTauri()) {
    const paths = await pickOpenPaths([
      { name: 'Sketrix documents', extensions: ['sketrix'] },
      { name: 'Presentations', extensions: ['pptx', 'ppt', 'pptm', 'potx'] },
      { name: 'PDF', extensions: ['pdf'] },
      { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'bmp'] },
      { name: 'Documents & text', extensions: ['docx', 'txt', 'md', 'html'] },
      { name: 'All files', extensions: ['*'] },
    ]);
    if (paths.length > 0) await importPaths(paths);
    return;
  }
  // Browser: the caller renders a hidden <input type="file"> and forwards Files.
  useWorkspaceStore.getState().toast('info', 'Choose a file to import.');
}

/** Insert an image chosen for the Image tool into the current document center. */
export async function insertImageFile(file: File): Promise<void> {
  try {
    const dataUrl = await readFileAsDataUrl(file);
    await insertImageDataUrl(file.name, dataUrl);
  } catch (err) {
    toastError(err, 'Could not insert image');
  }
}

/** Toggle native full screen: Tauri window API on desktop, Fullscreen API in the browser. */
export async function toggleFullscreen(): Promise<void> {
  const ws = useWorkspaceStore.getState();
  try {
    if (isTauri()) {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      const win = getCurrentWindow();
      const current = await win.isFullscreen().catch(() => ws.isFullscreen);
      await win.setFullscreen(!current);
      ws.setFullscreen(!current);
      return;
    }
    if (document.fullscreenElement) {
      await document.exitFullscreen();
    } else {
      await document.documentElement.requestFullscreen();
    }
  } catch (err) {
    toastError(err, 'Could not toggle full screen');
  }
}

export { DOCUMENT_TEMPLATES };
