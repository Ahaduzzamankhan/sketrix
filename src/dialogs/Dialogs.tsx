// Modal dialogs driven by workspaceStore.activeDialog: export, settings,
// keyboard shortcuts, command palette, import/export warnings, recovery,
// backups and generic confirm. Each control calls a real store/service
// action; dialogs close on backdrop click or Escape (global shortcut).

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AlertTriangle, Check, Download, History, Search, Settings as SettingsIcon, Trash2, X,
} from 'lucide-react';
import { useDocumentStore } from '../stores/documentStore';
import { useWorkspaceStore, type ThemeMode } from '../stores/workspaceStore';
import { useToolStore } from '../stores/toolStore';
import { getEngine } from '../canvas/engineRegistry';
import { SHORTCUT_DEFS } from '../hooks/useShortcuts';
import {
  discardRecoveryEntry, exportCurrent, goHome, loadRecoveryEntries, restoreBackupById, restoreRecovery, saveCurrent,
} from '../services/documentActions';
import { listBackups, setPreference } from '../services/storage';
import { PrimaryBtn, SectionTitle, SliderField, TextBtn, ToggleRow } from '../components/controls';
import type { BackupEntry, ExportFormat, ExportScope } from '../types';

function DialogShell({ title, children, onClose, wide }: { title: string; children: ReactNode; onClose: () => void; wide?: boolean }) {
  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/45 p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`sk-anim-pop max-h-[88vh] w-full ${wide ? 'max-w-[640px]' : 'max-w-[480px]'} overflow-y-auto rounded-xl border border-line bg-elevated shadow-dialog sk-scroll`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sticky top-0 flex h-12 items-center gap-2 border-b border-line bg-elevated px-4">
          <h2 className="flex-1 truncate text-sm font-semibold text-ink">{title}</h2>
          <button type="button" aria-label="Close dialog" onClick={onClose} className="flex h-8 w-8 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-ink">
            <X size={16} />
          </button>
        </div>
        <div className="p-4">{children}</div>
      </div>
    </div>
  );
}

const EXPORT_FORMATS: { id: ExportFormat; label: string; note: string }[] = [
  { id: 'pdf', label: 'PDF', note: 'Multipage document' },
  { id: 'pptx', label: 'PowerPoint', note: 'Editable slides' },
  { id: 'png', label: 'PNG', note: 'Raster image' },
  { id: 'jpeg', label: 'JPEG', note: 'Raster image' },
  { id: 'webp', label: 'WebP', note: 'Raster image' },
  { id: 'svg', label: 'SVG', note: 'Vector (desktop)' },
  { id: 'html', label: 'HTML', note: 'Web page' },
  { id: 'markdown', label: 'Markdown', note: 'Text + notes' },
  { id: 'json', label: 'Sketrix JSON', note: 'Native document' },
];

function ExportDialog({ onClose }: { onClose: () => void }) {
  const selectionCount = useDocumentStore((s) => s.selection.length);
  const workspace = useDocumentStore((s) => s.doc?.workspace ?? '');
  const [format, setFormat] = useState<ExportFormat>(workspace === 'presentation' ? 'pptx' : 'pdf');
  const [scope, setScope] = useState<ExportScope>('page');
  const [includeBackground, setIncludeBackground] = useState(true);
  const [includeNotes, setIncludeNotes] = useState(true);
  const [scale, setScale] = useState('2');
  const [quality, setQuality] = useState(92);
  const [busy, setBusy] = useState(false);

  const run = async () => {
    setBusy(true);
    const ok = await exportCurrent(format, scope, {
      includeBackground,
      includeNotes,
      includeGrid: includeBackground,
      scale: Number(scale),
      quality: quality / 100,
    });
    setBusy(false);
    if (ok) onClose();
  };

  return (
    <div>
      <SectionTitle>Format</SectionTitle>
      <div className="mb-3 grid grid-cols-3 gap-1.5" role="radiogroup" aria-label="Export format">
        {EXPORT_FORMATS.map((f) => (
          <button
            key={f.id}
            type="button"
            role="radio"
            aria-checked={format === f.id}
            onClick={() => setFormat(f.id)}
            className={`rounded-md border px-2 py-2 text-left ${format === f.id ? 'border-accent bg-accent-soft' : 'border-line bg-surface hover:border-strong'}`}
          >
            <span className="block text-sm font-medium text-ink">{f.label}</span>
            <span className="block text-2xs text-faint">{f.note}</span>
          </button>
        ))}
      </div>
      <SectionTitle>Scope</SectionTitle>
      <div className="mb-3 flex flex-col gap-1" role="radiogroup" aria-label="Export scope">
        {([
          ['page', 'Current page'],
          ['selection', `Selected objects (${selectionCount})`],
          ['all', 'All pages'],
        ] as [ExportScope, string][]).map(([value, label]) => (
          <label key={value} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 hover:bg-hover">
            <input type="radio" name="export-scope" checked={scope === value} disabled={value === 'selection' && selectionCount === 0}
              onChange={() => setScope(value)} />
            <span className="text-sm text-ink">{label}</span>
          </label>
        ))}
      </div>
      <ToggleRow label="Include page background" checked={includeBackground} onChange={setIncludeBackground} />
      <ToggleRow label="Include notes (where supported)" checked={includeNotes} onChange={setIncludeNotes} />
      {(format === 'png' || format === 'jpeg' || format === 'webp' || format === 'svg' || format === 'html') && (
        <label className="mb-2 block">
          <span className="mb-1 block text-xs text-muted">Raster scale</span>
          <select aria-label="Raster scale" className="h-8 w-full rounded-md border border-line bg-surface px-2 text-sm text-ink" value={scale} onChange={(e) => setScale(e.target.value)}>
            <option value="1">1× (page size)</option>
            <option value="2">2× (retina)</option>
            <option value="3">3× (print)</option>
          </select>
        </label>
      )}
      {(format === 'jpeg' || format === 'webp') && (
        <SliderField label="Quality" value={quality} min={10} max={100} step={1} format={(v) => `${v}%`} onChange={setQuality} />
      )}
      <div className="mt-4 flex justify-end gap-2">
        <TextBtn onClick={onClose}>Cancel</TextBtn>
        <PrimaryBtn onClick={() => void run()} disabled={busy}>
          <Download size={15} /> {busy ? 'Exporting…' : 'Export'}
        </PrimaryBtn>
      </div>
    </div>
  );
}

function SettingsDialog({ onClose }: { onClose: () => void }) {
  const theme = useWorkspaceStore((s) => s.theme);
  const setTheme = useWorkspaceStore((s) => s.setTheme);
  const rightPanelWidth = useWorkspaceStore((s) => s.rightPanelWidth);
  const setLayout = useWorkspaceStore((s) => s.setLayout);
  const docSettings = useDocumentStore((s) => s.doc?.settings);
  const setDocSettings = useDocumentStore((s) => s.setSettings);
  // NOTE: select the doc object itself (stable reference). Returning a fresh
  // object literal from a Zustand selector causes an infinite render loop.
  const docForInfo = useDocumentStore((s) => s.doc);
  const docInfo = docForInfo
    ? {
        title: docForInfo.title,
        workspace: docForInfo.workspace,
        pages: docForInfo.pages.length,
        objects: docForInfo.pages.reduce((sum, p) => sum + p.objects.length, 0),
        createdAt: docForInfo.meta.createdAt,
        updatedAt: docForInfo.meta.updatedAt,
        sizeText: docForInfo.infinite ? 'Infinite canvas' : `${docForInfo.width} × ${docForInfo.height}`,
      }
    : null;

  const applyTheme = (next: ThemeMode) => {
    setTheme(next);
    void setPreference('theme', next);
  };

  return (
    <div>
      <SectionTitle>Theme</SectionTitle>
      <div className="mb-3 grid grid-cols-4 gap-1.5" role="radiogroup" aria-label="Theme">
        {(['light', 'dark', 'high-contrast', 'system'] as ThemeMode[]).map((t) => (
          <button
            key={t}
            type="button"
            role="radio"
            aria-checked={theme === t}
            onClick={() => applyTheme(t)}
            className={`rounded-md border px-2 py-2 text-sm capitalize ${theme === t ? 'border-accent bg-accent-soft font-medium text-ink' : 'border-line bg-surface text-muted hover:border-strong'}`}
          >
            {t.replace('-', ' ')}
          </button>
        ))}
      </div>

      <SectionTitle>Layout</SectionTitle>
      <SliderField label="Inspector width" value={rightPanelWidth} min={220} max={520} step={4} format={(v) => `${v}px`}
        onChange={(v) => setLayout({ rightPanelWidth: v })}
        onCommit={() => void setPreference('rightPanelWidth', rightPanelWidth)} />

      {docSettings ? (
        <>
          <SectionTitle>Document</SectionTitle>
          <ToggleRow label="Snap to grid" checked={docSettings.gridSnap} onChange={(v) => setDocSettings({ gridSnap: v })} />
          <ToggleRow label="Snap to objects" checked={docSettings.objectSnap} onChange={(v) => setDocSettings({ objectSnap: v })} />
          <label className="mb-2 block">
            <span className="mb-1 block text-xs text-muted">Autosave interval</span>
            <select aria-label="Autosave interval" className="h-8 w-full rounded-md border border-line bg-surface px-2 text-sm text-ink" value={docSettings.autosaveSeconds}
              onChange={(e) => setDocSettings({ autosaveSeconds: Number(e.target.value) })}>
              <option value={0}>Off</option>
              <option value={15}>Every 15 seconds</option>
              <option value={30}>Every 30 seconds</option>
              <option value={60}>Every minute</option>
              <option value={120}>Every 2 minutes</option>
            </select>
          </label>
        </>
      ) : (
        <p className="mb-2 text-sm text-muted">Open a document to change snap and autosave settings.</p>
      )}

      {docInfo && (
        <>
          <SectionTitle>Document properties</SectionTitle>
          <dl className="mb-2 grid grid-cols-[110px_1fr] gap-x-3 gap-y-1 rounded-lg border border-line bg-surface px-3 py-2.5 text-sm">
            <dt className="text-muted">Title</dt><dd className="truncate text-ink">{docInfo.title}</dd>
            <dt className="text-muted">Workspace</dt><dd className="capitalize text-ink">{docInfo.workspace}</dd>
            <dt className="text-muted">Pages</dt><dd className="text-ink">{docInfo.pages}</dd>
            <dt className="text-muted">Objects</dt><dd className="text-ink">{docInfo.objects}</dd>
            <dt className="text-muted">Page size</dt><dd className="text-ink">{docInfo.sizeText}</dd>
            <dt className="text-muted">Created</dt><dd className="text-ink">{new Date(docInfo.createdAt).toLocaleString()}</dd>
            <dt className="text-muted">Updated</dt><dd className="text-ink">{new Date(docInfo.updatedAt).toLocaleString()}</dd>
          </dl>
        </>
      )}

      <div className="mt-4 flex items-center justify-end gap-2">
        <TextBtn onClick={onClose}>Done</TextBtn>
      </div>
      <p className="mt-2 flex items-center gap-1 text-2xs text-faint"><SettingsIcon size={12} /> Theme and layout preferences are stored locally (SQLite on desktop).</p>
    </div>
  );
}

function ShortcutsDialog() {
  return (
    <div>
      <div className="overflow-hidden rounded-lg border border-line">
        {SHORTCUT_DEFS.map((s, i) => (
          <div key={s.label} className={`flex items-center gap-3 px-3 py-2 ${i % 2 === 0 ? 'bg-surface' : 'bg-panel'}`}>
            <kbd className="min-w-[170px] rounded border border-line bg-elevated px-2 py-0.5 font-mono text-xs text-ink">{s.keys}</kbd>
            <span className="text-sm text-muted">{s.label}</span>
          </div>
        ))}
      </div>
      <p className="mt-3 text-xs text-faint">Hold Space to pan at any time. While editing text, Esc commits the text.</p>
    </div>
  );
}

interface PaletteCommand {
  id: string;
  label: string;
  hint: string;
  run: () => void;
}

function CommandPalette({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { inputRef.current?.focus(); }, []);

  const commands = useMemo<PaletteCommand[]>(() => {
    const doc = useDocumentStore.getState();
    const ws = useWorkspaceStore.getState();
    const tools = useToolStore.getState();
    const engine = getEngine();
    const list: PaletteCommand[] = [
      { id: 'home', label: 'Go to home screen', hint: 'New, recent, import', run: () => goHome() },
      { id: 'save', label: 'Save document', hint: 'Ctrl+S', run: () => void saveCurrent(false) },
      { id: 'saveas', label: 'Save as…', hint: 'New file', run: () => void saveCurrent(true) },
      { id: 'export', label: 'Export document…', hint: 'PDF, PPTX, images', run: () => ws.openDialog('export') },
      { id: 'present', label: 'Start presentation', hint: 'F5', run: () => ws.startPresenter(Math.max(0, doc.doc?.pages.findIndex((p) => p.id === doc.activePageId) ?? 0)) },
      { id: 'board', label: 'Teach board mode (distraction-free)', hint: 'Esc to exit', run: () => ws.setBoardMode(true) },
      { id: 'undo', label: 'Undo', hint: 'Ctrl+Z', run: () => doc.undo() },
      { id: 'redo', label: 'Redo', hint: 'Ctrl+Shift+Z', run: () => doc.redo() },
      { id: 'selectall', label: 'Select all objects', hint: 'Ctrl+A', run: () => doc.selectAll() },
      { id: 'duplicate', label: 'Duplicate selection', hint: 'Ctrl+D', run: () => doc.duplicateSelection() },
      { id: 'paste', label: 'Paste', hint: 'Ctrl+V', run: () => doc.paste() },
      { id: 'delete', label: 'Delete selection', hint: 'Del', run: () => doc.deleteSelection() },
      { id: 'addpage', label: 'Add page', hint: 'After current', run: () => doc.addPage() },
      { id: 'duppage', label: 'Duplicate page', hint: 'Current page', run: () => { if (doc.activePageId) doc.duplicatePage(doc.activePageId); } },
      { id: 'delpage', label: 'Delete page', hint: 'Current page', run: () => { if (doc.activePageId) doc.deletePage(doc.activePageId); } },
      { id: 'fit', label: 'Fit page to window', hint: 'Zoom', run: () => engine?.fitPage() },
      { id: 'zoomin', label: 'Zoom in', hint: 'Ctrl++', run: () => engine?.zoomIn() },
      { id: 'zoomout', label: 'Zoom out', hint: 'Ctrl+−', run: () => engine?.zoomOut() },
      { id: 'settings', label: 'Open settings', hint: 'Theme, layout, document', run: () => ws.openDialog('settings') },
      { id: 'shortcuts', label: 'Keyboard shortcuts', hint: 'Reference', run: () => ws.openDialog('shortcuts') },
      { id: 'recovery', label: 'Autosave recovery…', hint: 'Restore unsaved work', run: () => ws.openDialog('recovery') },
      { id: 'backups', label: 'Backups…', hint: 'Restore a saved snapshot', run: () => ws.openDialog('backups') },
    ];
    const toolCommands: PaletteCommand[] = [
      { id: 'tool-select', label: 'Select tool', hint: 'V', run: () => tools.setTool('select') },
      { id: 'tool-hand', label: 'Hand (pan) tool', hint: 'H', run: () => tools.setTool('hand') },
      { id: 'tool-pen', label: 'Ballpoint pen', hint: 'B', run: () => tools.setTool('ballpoint') },
      { id: 'tool-text', label: 'Text tool', hint: 'T', run: () => tools.setTool('text') },
      { id: 'tool-sticky', label: 'Sticky note tool', hint: 'N', run: () => tools.setTool('sticky') },
      { id: 'tool-eraser', label: 'Pixel eraser', hint: 'E', run: () => tools.setTool('pixel-eraser') },
    ];
    return [...list, ...toolCommands];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter((c) => c.label.toLowerCase().includes(q) || c.hint.toLowerCase().includes(q));
  }, [query, commands]);

  useEffect(() => setActive(0), [query]);

  const runActive = () => {
    const cmd = filtered[active];
    if (!cmd) return;
    onClose();
    cmd.run();
  };

  return (
    <div>
      <label className="mb-2 flex items-center gap-2 rounded-md border border-line bg-surface px-2">
        <Search size={15} className="shrink-0 text-faint" />
        <input
          ref={inputRef}
          type="text"
          aria-label="Command search"
          placeholder="Type a command…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(filtered.length - 1, a + 1)); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
            else if (e.key === 'Enter') { e.preventDefault(); runActive(); }
          }}
          className="h-9 min-w-0 flex-1 bg-transparent text-sm text-ink outline-none"
        />
      </label>
      <ul className="max-h-[320px] overflow-y-auto" role="listbox" aria-label="Commands">
        {filtered.map((cmd, i) => (
          <li key={cmd.id}>
            <button
              type="button"
              role="option"
              aria-selected={i === active}
              onMouseEnter={() => setActive(i)}
              onClick={() => { onClose(); cmd.run(); }}
              className={`flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left ${i === active ? 'bg-accent-soft text-ink' : 'text-muted'}`}
            >
              <span className="min-w-0 flex-1 truncate text-sm">{cmd.label}</span>
              <span className="shrink-0 text-xs text-faint">{cmd.hint}</span>
            </button>
          </li>
        ))}
        {filtered.length === 0 && <li className="px-2.5 py-6 text-center text-sm text-faint">No commands match “{query}”.</li>}
      </ul>
    </div>
  );
}

function WarningsDialog({ onClose }: { onClose: () => void }) {
  const data = useWorkspaceStore((s) => s.dialogData);
  const warnings = data.warnings ?? [];
  const title = typeof data.title === 'string' && data.title ? data.title : 'Import completed with warnings';
  return (
    <div>
      <div className="mb-3 flex items-start gap-2.5 rounded-lg border border-warn/50 bg-warn/10 px-3 py-2.5">
        <AlertTriangle size={17} className="mt-0.5 shrink-0 text-warn" />
        <p className="text-sm text-ink">
          {warnings.length} item{warnings.length === 1 ? '' : 's'} need{warnings.length === 1 ? 's' : ''} attention. Nothing was silently dropped — unsupported or degraded elements are listed below.
        </p>
      </div>
      <ul className="sk-scroll max-h-[340px] divide-y divide-line overflow-y-auto rounded-lg border border-line">
        {warnings.map((w, i) => (
          <li key={i} className="px-3 py-2 text-sm">
            <span className="font-mono text-xs text-faint">{w.slide ? `Slide ${w.slide} · ` : ''}{w.code}</span>
            <span className="mt-0.5 block text-ink">{w.message}</span>
          </li>
        ))}
        {warnings.length === 0 && <li className="px-3 py-6 text-center text-sm text-muted">No warnings.</li>}
      </ul>
      <div className="mt-4 flex justify-end">
        <PrimaryBtn onClick={onClose}><Check size={15} /> OK</PrimaryBtn>
      </div>
    </div>
  );
}

function RecoveryDialog({ onClose }: { onClose: () => void }) {
  const recovery = useWorkspaceStore((s) => s.recovery);
  useEffect(() => { void loadRecoveryEntries(); }, []);
  return (
    <div>
      <p className="mb-3 text-sm text-muted">Autosave recovery snapshots found on this device. Restoring replaces the document currently open (after confirmation if it has unsaved changes).</p>
      {recovery.length === 0 ? (
        <p className="rounded-lg border border-line bg-surface px-3 py-6 text-center text-sm text-muted">No recovery data found.</p>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {recovery.map((entry) => (
            <li key={entry.documentId} className="flex items-center gap-3 px-3 py-2.5">
              <History size={16} className="shrink-0 text-warn" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-ink">{entry.title}</span>
                <span className="block text-xs text-faint">{entry.workspace} · autosaved {new Date(entry.savedAt).toLocaleString()}</span>
              </span>
              <TextBtn onClick={() => { onClose(); restoreRecovery(entry.documentId); }}>Restore</TextBtn>
              <button type="button" aria-label={`Discard recovery for ${entry.title}`} title="Discard recovery"
                className="flex h-8 w-8 items-center justify-center rounded-md text-muted hover:bg-danger-soft hover:text-danger"
                onClick={() => void discardRecoveryEntry(entry.documentId)}>
                <Trash2 size={15} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-4 flex justify-end"><TextBtn onClick={onClose}>Close</TextBtn></div>
    </div>
  );
}

function BackupsDialog({ onClose }: { onClose: () => void }) {
  const docId = useDocumentStore((s) => s.doc?.id ?? null);
  const [backups, setBackups] = useState<BackupEntry[]>([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void (async () => {
      try {
        const list = docId ? await listBackups(docId) : [];
        if (!cancelled) setBackups(list);
      } catch {
        if (!cancelled) setBackups([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [docId]);

  return (
    <div>
      <p className="mb-3 text-sm text-muted">Backup snapshots created by the desktop app when this document is saved. In the browser there are no file backups — use Save to keep work in the local library.</p>
      {loading ? (
        <p className="rounded-lg border border-line bg-surface px-3 py-6 text-center text-sm text-muted">Loading backups…</p>
      ) : backups.length === 0 ? (
        <p className="rounded-lg border border-line bg-surface px-3 py-6 text-center text-sm text-muted">No backups for this document yet.</p>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {backups.map((b) => (
            <li key={b.id} className="flex items-center gap-3 px-3 py-2.5">
              <span className="min-w-0 flex-1">
                <span className="block text-sm text-ink">{new Date(b.createdAt).toLocaleString()}</span>
                <span className="block truncate text-xs text-faint">{b.reason} · {(b.size / 1024).toFixed(1)} KB</span>
              </span>
              <TextBtn onClick={() => { onClose(); void restoreBackupById(b.id); }}>Restore</TextBtn>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-4 flex justify-end"><TextBtn onClick={onClose}>Close</TextBtn></div>
    </div>
  );
}

function ConfirmDialog({ onClose }: { onClose: () => void }) {
  const data = useWorkspaceStore((s) => s.dialogData);
  const message = typeof data.message === 'string' ? data.message : 'Are you sure?';
  const confirmLabel = typeof data.confirmLabel === 'string' ? data.confirmLabel : 'Confirm';
  return (
    <div>
      <p className="text-sm text-ink">{message}</p>
      <div className="mt-5 flex justify-end gap-2">
        <TextBtn onClick={onClose}>Cancel</TextBtn>
        <button
          type="button"
          onClick={() => { onClose(); const fn = data.onConfirm; if (typeof fn === 'function') (fn as () => void)(); }}
          className="inline-flex h-8 items-center rounded-md bg-danger px-3 text-sm font-medium text-white hover:opacity-90"
        >
          {confirmLabel}
        </button>
      </div>
    </div>
  );
}

export function Dialogs() {
  const active = useWorkspaceStore((s) => s.activeDialog);
  const closeDialog = useWorkspaceStore((s) => s.closeDialog);
  if (!active || active === 'home') return null;

  const titles: Record<string, string> = {
    export: 'Export document',
    settings: 'Settings',
    shortcuts: 'Keyboard shortcuts',
    'command-palette': 'Command palette',
    'import-warnings': 'Warnings',
    recovery: 'Autosave recovery',
    backups: 'Backups',
    confirm: 'Confirm',
  };

  return (
    <DialogShell title={titles[active] ?? 'Dialog'} onClose={closeDialog} wide={active === 'shortcuts' || active === 'command-palette'}>
      {active === 'export' && <ExportDialog onClose={closeDialog} />}
      {active === 'settings' && <SettingsDialog onClose={closeDialog} />}
      {active === 'shortcuts' && <ShortcutsDialog />}
      {active === 'command-palette' && <CommandPalette onClose={closeDialog} />}
      {active === 'import-warnings' && <WarningsDialog onClose={closeDialog} />}
      {active === 'recovery' && <RecoveryDialog onClose={closeDialog} />}
      {active === 'backups' && <BackupsDialog onClose={closeDialog} />}
      {active === 'confirm' && <ConfirmDialog onClose={closeDialog} />}
    </DialogShell>
  );
}
