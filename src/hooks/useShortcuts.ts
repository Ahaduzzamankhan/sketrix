// Global keyboard shortcuts. Tool-switch keys are ignored while typing in a
// text field; editing keys (undo/redo/... ) defer to the browser while a text
// object is being edited, except Escape (commit) and Ctrl/Cmd+S (save).

import { useEffect } from 'react';
import { useDocumentStore } from '../stores/documentStore';
import { useToolStore } from '../stores/toolStore';
import { useWorkspaceStore } from '../stores/workspaceStore';
import { getEngine } from '../canvas/engineRegistry';
import { saveCurrent, toggleFullscreen } from '../services/documentActions';
import type { ToolId } from '../types';

export interface ShortcutDef {
  keys: string;
  label: string;
}

export const SHORTCUT_DEFS: ShortcutDef[] = [
  { keys: 'Ctrl/⌘+Z', label: 'Undo' },
  { keys: 'Ctrl/⌘+Shift+Z / Ctrl+Y', label: 'Redo' },
  { keys: 'Ctrl/⌘+S', label: 'Save document' },
  { keys: 'Ctrl/⌘+A', label: 'Select all objects' },
  { keys: 'Ctrl/⌘+C / X / V', label: 'Copy / Cut / Paste' },
  { keys: 'Ctrl/⌘+D', label: 'Duplicate selection' },
  { keys: 'Delete / Backspace', label: 'Delete selection' },
  { keys: 'Arrow keys (Shift = ×10)', label: 'Nudge selection' },
  { keys: 'Ctrl/⌘+ + / − / 0', label: 'Zoom in / out / fit page' },
  { keys: 'Ctrl/⌘+K', label: 'Command palette' },
  { keys: 'V', label: 'Select tool' },
  { keys: 'H (or hold Space)', label: 'Hand / pan tool' },
  { keys: 'B', label: 'Ballpoint pen' },
  { keys: 'E', label: 'Pixel eraser' },
  { keys: 'L', label: 'Lasso select' },
  { keys: 'T', label: 'Text tool' },
  { keys: 'N', label: 'Sticky note tool' },
  { keys: 'Page Up / Page Down', label: 'Previous / next page' },
  { keys: 'F5', label: 'Start presentation' },
  { keys: 'F11', label: 'Toggle full screen' },
  { keys: 'Esc', label: 'Commit text / close dialog / stop presenting' },
];

const TOOL_KEYS: Record<string, ToolId> = {
  v: 'select',
  h: 'hand',
  b: 'ballpoint',
  e: 'pixel-eraser',
  l: 'lasso',
  t: 'text',
  n: 'sticky',
};

function isTypingTarget(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  if (!t) return false;
  return t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable;
}

export function useShortcuts(): void {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const doc = useDocumentStore.getState();
      const ws = useWorkspaceStore.getState();
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();

      // Escape always works (commit text, close dialog, stop presenting).
      if (e.key === 'Escape') {
        if (doc.editingTextId) { doc.endTextEdit(true); e.preventDefault(); return; }
        if (ws.boardMode) { ws.setBoardMode(false); e.preventDefault(); return; }
        if (ws.activeDialog) { ws.closeDialog(); e.preventDefault(); return; }
        if (ws.presenter.active) { ws.stopPresenter(); e.preventDefault(); return; }
        return;
      }

      if (e.key === 'F11') {
        e.preventDefault();
        void toggleFullscreen();
        return;
      }

      // Presenter navigation takes precedence over editing shortcuts.
      if (ws.presenter.active) {
        if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') {
          const pages = doc.doc?.pages.length ?? 1;
          ws.setPresenterIndex(Math.min(pages - 1, ws.presenter.index + 1));
          e.preventDefault();
        } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
          ws.setPresenterIndex(Math.max(0, ws.presenter.index - 1));
          e.preventDefault();
        } else if (key === 'b') {
          ws.patchPresenter({ blank: !ws.presenter.blank });
          e.preventDefault();
        }
        return;
      }

      if (mod && key === 's') {
        e.preventDefault();
        void saveCurrent(false);
        return;
      }
      if (mod && key === 'k') {
        e.preventDefault();
        ws.openDialog('command-palette');
        return;
      }

      // While editing text, let the field handle undo/cut/copy/paste/typing.
      if (doc.editingTextId || isTypingTarget(e)) return;
      if (!doc.doc) return;

      if (mod && key === 'z' && !e.shiftKey) { e.preventDefault(); doc.undo(); return; }
      if (mod && (key === 'y' || (key === 'z' && e.shiftKey))) { e.preventDefault(); doc.redo(); return; }
      if (mod && key === 'a') { e.preventDefault(); doc.selectAll(); return; }
      if (mod && key === 'c') { doc.copySelection(); return; }
      if (mod && key === 'x') { doc.cutSelection(); return; }
      if (mod && key === 'v') { doc.paste(); return; }
      if (mod && key === 'd') { e.preventDefault(); doc.duplicateSelection(); return; }

      const engine = getEngine();
      if (mod && (e.key === '=' || e.key === '+')) { e.preventDefault(); engine?.zoomIn(); return; }
      if (mod && e.key === '-') { e.preventDefault(); engine?.zoomOut(); return; }
      if (mod && e.key === '0') { e.preventDefault(); engine?.fitPage(); return; }

      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        doc.deleteSelection();
        return;
      }
      if (e.key === 'F5') {
        e.preventDefault();
        const idx = doc.doc.pages.findIndex((p) => p.id === doc.activePageId);
        ws.startPresenter(Math.max(0, idx));
        return;
      }
      if (e.key === 'PageDown' || e.key === 'PageUp') {
        const pages = doc.doc.pages;
        const idx = pages.findIndex((p) => p.id === doc.activePageId);
        const next = e.key === 'PageDown' ? Math.min(pages.length - 1, idx + 1) : Math.max(0, idx - 1);
        if (pages[next]) doc.setActivePage(pages[next].id);
        e.preventDefault();
        return;
      }
      if (e.key.startsWith('Arrow') && doc.selection.length > 0) {
        const step = e.shiftKey ? 10 : 1;
        const d = e.key === 'ArrowLeft' ? [-step, 0] : e.key === 'ArrowRight' ? [step, 0] : e.key === 'ArrowUp' ? [0, -step] : [0, step];
        doc.nudgeSelection(d[0], d[1]);
        e.preventDefault();
        return;
      }
      if (!mod && !e.altKey && TOOL_KEYS[key]) {
        useToolStore.getState().setTool(TOOL_KEYS[key]);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}
