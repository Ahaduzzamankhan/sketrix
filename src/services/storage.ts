// Unified storage service. In the Tauri desktop app every call goes through
// IPC to the Rust core (SQLite index, atomic writes, backups, recovery).
// In a plain browser (Playwright / web preview) the same API is backed by
// localStorage so the full UI remains usable; unsupported desktop-only
// operations throw a clear error instead of silently pretending to work.

import type {
  BackupEntry,
  DocumentSummary,
  ExportRequestPayload,
  ExportResult,
  ImportResult,
  OpenDocumentResult,
  RecoveryEntry,
  SavedDocument,
} from '../types';
import { parseDocumentJson } from './migration';

export function isTauri(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as unknown as Record<string, unknown>;
  return '__TAURI_INTERNALS__' in w || '__TAURI__' in w;
}

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke: tauriInvoke } = await import('@tauri-apps/api/core');
  return tauriInvoke<T>(cmd, args);
}

// ---------------------------------------------------------------------------
// Browser fallback store (localStorage)
// ---------------------------------------------------------------------------

interface BrowserRecord {
  id: string;
  path: string;
  title: string;
  workspace: DocumentSummary['workspace'];
  createdAt: number;
  updatedAt: number;
  openedAt: number | null;
  favorite: boolean;
  preview: string;
  json: string;
}

const LIB_KEY = 'sketrix.browser.library.v1';
const REC_KEY = 'sketrix.browser.recovery.v1';
const PREF_KEY = 'sketrix.browser.prefs.v1';

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (err) {
    throw new Error(`Local storage is full or unavailable: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function browserRecords(): BrowserRecord[] {
  return readJson<BrowserRecord[]>(LIB_KEY, []);
}

function toSummary(r: BrowserRecord): DocumentSummary {
  return {
    id: r.id,
    title: r.title,
    workspace: r.workspace,
    path: r.path,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    openedAt: r.openedAt,
    favorite: r.favorite,
    pageCount: 0,
    fileSize: r.json.length,
    preview: r.preview,
  };
}

function sortSummaries(list: DocumentSummary[], sort?: string): DocumentSummary[] {
  const arr = [...list];
  switch (sort) {
    case 'title':
      arr.sort((a, b) => a.title.localeCompare(b.title));
      break;
    case 'created':
      arr.sort((a, b) => a.createdAt - b.createdAt);
      break;
    case 'favorite':
      arr.sort((a, b) => Number(b.favorite) - Number(a.favorite) || b.updatedAt - a.updatedAt);
      break;
    default:
      arr.sort((a, b) => (b.openedAt ?? b.updatedAt) - (a.openedAt ?? a.updatedAt));
  }
  return arr;
}

function browserPreview(doc: { pages?: { objects?: { type?: string; text?: string; content?: { paragraphs?: { runs?: { text?: string }[] }[] } }[] }[] }): string {
  for (const page of doc.pages ?? []) {
    for (const obj of page.objects ?? []) {
      if (obj.type === 'text') {
        const text = (obj.content?.paragraphs ?? []).map((p) => (p.runs ?? []).map((r) => r.text ?? '').join('')).join(' ').trim();
        if (text) return text.slice(0, 140);
      } else if (obj.type === 'sticky' && obj.text?.trim()) {
        return obj.text.trim().slice(0, 140);
      } else if (obj.type === 'shape' && obj.text?.trim()) {
        return obj.text.trim().slice(0, 140);
      }
    }
  }
  return '';
}

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------

export async function listDocuments(query?: string, sort?: string): Promise<DocumentSummary[]> {
  if (isTauri()) {
    return invoke<DocumentSummary[]>('list_documents', { query: query ?? null, sort: sort ?? null });
  }
  let list = browserRecords().map(toSummary);
  // pageCount is derived lazily from stored JSON only for the returned rows.
  list = list.map((s) => {
    const rec = browserRecords().find((r) => r.id === s.id);
    let pageCount = 0;
    if (rec) {
      try {
        pageCount = (JSON.parse(rec.json) as { pages?: unknown[] }).pages?.length ?? 0;
      } catch {
        pageCount = 0;
      }
    }
    return { ...s, pageCount };
  });
  if (query?.trim()) {
    const q = query.trim().toLowerCase();
    list = list.filter((d) => d.title.toLowerCase().includes(q) || d.path.toLowerCase().includes(q) || d.workspace.includes(q));
  }
  return sortSummaries(list, sort);
}

export async function openDocument(summary: DocumentSummary): Promise<OpenDocumentResult> {
  if (isTauri()) {
    return invoke<OpenDocumentResult>('open_document', { path: summary.path });
  }
  const rec = browserRecords().find((r) => r.id === summary.id);
  if (!rec) throw new Error(`Document '${summary.title}' was not found in the browser library.`);
  const now = Date.now();
  const updated = browserRecords().map((r) => (r.id === rec.id ? { ...r, openedAt: now } : r));
  writeJson(LIB_KEY, updated);
  return { doc: parseDocumentJson(rec.json), path: rec.path, warning: null, recoveredFrom: null };
}

export async function saveDocument(doc: unknown, path?: string | null): Promise<SavedDocument> {
  if (isTauri()) {
    return invoke<SavedDocument>('save_document', { document: doc, path: path ?? null });
  }
  const d = doc as { id: string; title: string; workspace: DocumentSummary['workspace']; meta?: { createdAt?: number; updatedAt?: number } };
  const json = JSON.stringify(doc);
  const records = browserRecords();
  const existing = records.find((r) => r.id === d.id);
  const finalPath = path ?? existing?.path ?? `Sketrix Library/${d.title}.sketrix`;
  const now = Date.now();
  const rec: BrowserRecord = {
    id: d.id,
    path: finalPath,
    title: d.title,
    workspace: d.workspace,
    createdAt: existing?.createdAt ?? d.meta?.createdAt ?? now,
    updatedAt: now,
    openedAt: existing?.openedAt ?? null,
    favorite: existing?.favorite ?? false,
    preview: browserPreview(doc as Parameters<typeof browserPreview>[0]),
    json,
  };
  writeJson(LIB_KEY, [...records.filter((r) => r.id !== d.id), rec]);
  return { id: d.id, path: finalPath, title: d.title, updatedAt: now, size: json.length, backupsKept: 0 };
}

export async function deleteDocument(id: string): Promise<void> {
  if (isTauri()) {
    await invoke('delete_document', { id });
    return;
  }
  writeJson(LIB_KEY, browserRecords().filter((r) => r.id !== id));
  const recovery = readJson<Record<string, BrowserRecord>>(REC_KEY, {});
  delete recovery[id];
  writeJson(REC_KEY, recovery);
}

export async function setFavorite(id: string, favorite: boolean): Promise<void> {
  if (isTauri()) {
    await invoke('set_favorite', { id, favorite });
    return;
  }
  writeJson(LIB_KEY, browserRecords().map((r) => (r.id === id ? { ...r, favorite } : r)));
}

// ---------------------------------------------------------------------------
// Autosave / recovery / backups
// ---------------------------------------------------------------------------

export async function autosaveDocument(doc: unknown): Promise<RecoveryEntry> {
  if (isTauri()) {
    return invoke<RecoveryEntry>('autosave_document', { document: doc });
  }
  const d = doc as { id: string; title: string; workspace: DocumentSummary['workspace'] };
  const recovery = readJson<Record<string, BrowserRecord>>(REC_KEY, {});
  const now = Date.now();
  const json = JSON.stringify(doc);
  recovery[d.id] = {
    id: d.id,
    path: `recovery/${d.id}.sketrix`,
    title: d.title,
    workspace: d.workspace,
    createdAt: now,
    updatedAt: now,
    openedAt: null,
    favorite: false,
    preview: browserPreview(doc as Parameters<typeof browserPreview>[0]),
    json,
  };
  writeJson(REC_KEY, recovery);
  return { documentId: d.id, title: d.title, workspace: d.workspace, savedAt: now };
}

export async function listRecovery(): Promise<RecoveryEntry[]> {
  if (isTauri()) {
    return invoke<RecoveryEntry[]>('list_recovery');
  }
  const recovery = readJson<Record<string, BrowserRecord>>(REC_KEY, {});
  return Object.values(recovery).map((r) => ({ documentId: r.id, title: r.title, workspace: r.workspace, savedAt: r.updatedAt }));
}

export async function readRecovery(documentId: string): Promise<OpenDocumentResult> {
  if (isTauri()) {
    return invoke<OpenDocumentResult>('read_recovery', { documentId });
  }
  const recovery = readJson<Record<string, BrowserRecord>>(REC_KEY, {});
  const rec = recovery[documentId];
  if (!rec) throw new Error('Recovery data for this document no longer exists.');
  return { doc: parseDocumentJson(rec.json), path: null, warning: null, recoveredFrom: null };
}

export async function discardRecovery(documentId: string): Promise<void> {
  if (isTauri()) {
    await invoke('discard_recovery', { documentId });
    return;
  }
  const recovery = readJson<Record<string, BrowserRecord>>(REC_KEY, {});
  delete recovery[documentId];
  writeJson(REC_KEY, recovery);
}

export async function listBackups(documentId: string): Promise<BackupEntry[]> {
  if (isTauri()) {
    return invoke<BackupEntry[]>('list_backups', { documentId });
  }
  return [];
}

export async function restoreBackup(backupId: string): Promise<OpenDocumentResult> {
  if (isTauri()) {
    return invoke<OpenDocumentResult>('restore_backup', { backupId });
  }
  throw new Error('Backup restore is available in the desktop app.');
}

// ---------------------------------------------------------------------------
// Preferences
// ---------------------------------------------------------------------------

export async function getPreferences(): Promise<Record<string, unknown>> {
  if (isTauri()) {
    return invoke<Record<string, unknown>>('get_preferences');
  }
  return readJson<Record<string, unknown>>(PREF_KEY, {});
}

export async function setPreference(key: string, value: unknown): Promise<void> {
  if (isTauri()) {
    await invoke('set_preference', { key, value });
    return;
  }
  const prefs = readJson<Record<string, unknown>>(PREF_KEY, {});
  prefs[key] = value;
  writeJson(PREF_KEY, prefs);
}

// ---------------------------------------------------------------------------
// Import / export (desktop core) and native pickers
// ---------------------------------------------------------------------------

export async function readFileBase64(path: string): Promise<string> {
  if (!isTauri()) throw new Error('Reading a file by path requires the Sketrix desktop app.');
  return invoke<string>('read_file_base64', { path });
}

export async function importFilePath(path: string): Promise<ImportResult> {
  if (!isTauri()) throw new Error('Importing this file type requires the Sketrix desktop app.');
  return invoke<ImportResult>('import_file', { path });
}

export async function exportDocumentFile(request: ExportRequestPayload): Promise<ExportResult> {
  if (!isTauri()) throw new Error('This export format requires the Sketrix desktop app.');
  return invoke<ExportResult>('export_document_file', { request });
}

export interface PickFilter {
  name: string;
  extensions: string[];
}

export async function pickOpenPaths(filters: PickFilter[], multiple = true): Promise<string[]> {
  if (!isTauri()) return [];
  const { open } = await import('@tauri-apps/plugin-dialog');
  const result = await open({ multiple, filters });
  if (!result) return [];
  return (Array.isArray(result) ? result : [result]).map(String);
}

export async function pickSavePath(defaultName: string, filters: PickFilter[]): Promise<string | null> {
  if (!isTauri()) return defaultName;
  const { save } = await import('@tauri-apps/plugin-dialog');
  const result = await save({ defaultPath: defaultName, filters });
  return result ? String(result) : null;
}

// ---------------------------------------------------------------------------
// Browser file helpers
// ---------------------------------------------------------------------------

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error(`Could not read '${file.name}'.`));
    reader.readAsDataURL(file);
  });
}

export function readFileAsText(file: File): Promise<string> {
  return file.text();
}

export function readFileAsBytes(file: File): Promise<ArrayBuffer> {
  return file.arrayBuffer();
}
