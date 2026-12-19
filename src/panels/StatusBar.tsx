// Bottom status bar: save/autosave state, document statistics and zoom
// controls driven through the engine registry.

import { Crosshair, FileStack, Maximize, Minus, NotebookPen, Plus } from 'lucide-react';
import { useDocumentStore, selectActivePage } from '../stores/documentStore';
import { useWorkspaceStore } from '../stores/workspaceStore';
import { getEngine } from '../canvas/engineRegistry';
import { setPreference } from '../services/storage';
import { IconBtn } from '../components/controls';

function formatTime(at: number | null): string {
  if (!at) return '';
  return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function StatusBar() {
  const dirty = useDocumentStore((s) => s.dirty);
  const savedAt = useDocumentStore((s) => s.savedAt);
  const pageCount = useDocumentStore((s) => s.doc?.pages.length ?? 0);
  const pageIndex = useDocumentStore((s) => Math.max(0, s.doc?.pages.findIndex((p) => p.id === s.activePageId) ?? 0));
  const dimensions = useDocumentStore((s) => (s.doc ? (s.doc.infinite ? 'Infinite canvas' : `${s.doc.width} × ${s.doc.height}`) : ''));
  const objectCount = useDocumentStore((s) => selectActivePage(s)?.objects.length ?? 0);
  const selectionCount = useDocumentStore((s) => s.selection.length);
  const zoom = useWorkspaceStore((s) => s.view.scale);
  const autosaveState = useWorkspaceStore((s) => s.autosaveState);
  const lastAutosaveAt = useWorkspaceStore((s) => s.lastAutosaveAt);
  const pageNavigatorOpen = useWorkspaceStore((s) => s.pageNavigatorOpen);
  const notesOpen = useWorkspaceStore((s) => s.notesOpen);
  const setLayout = useWorkspaceStore((s) => s.setLayout);

  const zoomPct = Math.round(zoom * 100);
  const autosaveLabel =
    autosaveState === 'saving' ? 'Autosaving…' :
    autosaveState === 'saved' ? `Autosaved ${formatTime(lastAutosaveAt)}` :
    autosaveState === 'error' ? 'Autosave failed' : 'Autosave on';

  return (
    <footer className="flex h-8 shrink-0 items-center gap-2 border-t border-line bg-surface px-2 text-xs text-muted">
      <span className="inline-flex items-center gap-1.5">
        {dirty ? (
          <>
            <span className="h-2 w-2 rounded-full bg-warn" aria-hidden="true" />
            <span>Unsaved changes</span>
          </>
        ) : (
          <>
            <span className="h-2 w-2 rounded-full bg-success" aria-hidden="true" />
            <span>Saved{savedAt ? ` ${formatTime(savedAt)}` : ''}</span>
          </>
        )}
      </span>
      <span className="hidden text-faint sm:inline">·</span>
      <span className={autosaveState === 'error' ? 'text-danger' : ''}>{autosaveLabel}</span>
      <span className="hidden flex-1 text-center md:block">
        Page {pageCount === 0 ? 0 : pageIndex + 1} / {pageCount} · {dimensions} · {objectCount} object{objectCount === 1 ? '' : 's'} on page
        {selectionCount > 0 ? ` · ${selectionCount} selected` : ''}
      </span>
      <span className="flex-1 md:hidden" />
      <IconBtn
        label={pageNavigatorOpen ? 'Hide page navigator' : 'Show page navigator'}
        active={pageNavigatorOpen}
        onClick={() => { setLayout({ pageNavigatorOpen: !pageNavigatorOpen }); void setPreference('pageNavigatorOpen', !pageNavigatorOpen); }}
      >
        <FileStack size={14} />
      </IconBtn>
      <IconBtn
        label={notesOpen ? 'Hide page notes' : 'Show page notes'}
        active={notesOpen}
        onClick={() => { setLayout({ notesOpen: !notesOpen }); void setPreference('notesOpen', !notesOpen); }}
      >
        <NotebookPen size={14} />
      </IconBtn>
      <span className="mx-1 h-4 w-px bg-line" />
      <IconBtn label="Zoom out" onClick={() => getEngine()?.zoomOut()}>
        <Minus size={14} />
      </IconBtn>
      <button
        type="button"
        className="w-12 rounded px-1 py-0.5 text-center font-mono text-2xs hover:bg-hover"
        title="Fit page to window"
        aria-label={`Zoom ${zoomPct} percent. Activate to fit page.`}
        onClick={() => getEngine()?.fitPage()}
      >
        {zoomPct}%
      </button>
      <IconBtn label="Zoom in" onClick={() => getEngine()?.zoomIn()}>
        <Plus size={14} />
      </IconBtn>
      <IconBtn label="Fit page to window" onClick={() => getEngine()?.fitPage()}>
        <Maximize size={14} />
      </IconBtn>
      <IconBtn label="Zoom to selection" disabled={selectionCount === 0} onClick={() => getEngine()?.zoomToSelection()}>
        <Crosshair size={14} />
      </IconBtn>
    </footer>
  );
}
