// Teach / board mode bar: a minimal floating toolbar over a full-screen
// canvas (all chrome hidden), styled for live classroom teaching on a dark
// board. Pen tools and ink colors write directly to the tool store; board
// color chips set the active page background; Export opens the normal export
// dialog (Rust core on desktop). Esc exits (handled in useShortcuts).

import { ChevronLeft, ChevronRight, Download, Eraser, Highlighter, MousePointer2, PenLine, X, Zap } from 'lucide-react';
import { useDocumentStore } from '../stores/documentStore';
import { useToolStore } from '../stores/toolStore';
import { useWorkspaceStore } from '../stores/workspaceStore';
import type { ToolId } from '../types';

const INK_COLORS = ['#F8FAFC', '#FDE047', '#F59E0B', '#60A5FA', '#4ADE80', '#F87171'];
const BOARD_COLORS: { label: string; color: string }[] = [
  { label: 'Blackboard', color: '#0C0F12' },
  { label: 'Deep green', color: '#0E2019' },
  { label: 'Whiteboard', color: '#FFFFFF' },
];
const BOARD_TOOLS: { id: ToolId; label: string; Icon: typeof PenLine }[] = [
  { id: 'select', label: 'Select / move (V)', Icon: MousePointer2 },
  { id: 'ballpoint', label: 'Pen (B)', Icon: PenLine },
  { id: 'highlighter', label: 'Highlighter', Icon: Highlighter },
  { id: 'pixel-eraser', label: 'Eraser (E)', Icon: Eraser },
  { id: 'laser', label: 'Laser pointer', Icon: Zap },
];

export function BoardBar() {
  const tool = useToolStore((s) => s.tool);
  const setTool = useToolStore((s) => s.setTool);
  const setColor = useToolStore((s) => s.setColor);
  const penColor = useToolStore((s) => s.penStyle.color);
  const setBoardMode = useWorkspaceStore((s) => s.setBoardMode);
  const openDialog = useWorkspaceStore((s) => s.openDialog);
  const pageIndex = useDocumentStore((s) => Math.max(0, s.doc?.pages.findIndex((p) => p.id === s.activePageId) ?? 0));
  const pageCount = useDocumentStore((s) => s.doc?.pages.length ?? 0);
  const boardColor = useDocumentStore((s) => {
    const page = s.doc?.pages.find((p) => p.id === s.activePageId);
    return page?.background.color ?? '#0C0F12';
  });

  const stepPage = (delta: number) => {
    const store = useDocumentStore.getState();
    const pages = store.doc?.pages ?? [];
    const next = pages[Math.min(pages.length - 1, Math.max(0, pageIndex + delta))];
    if (next) store.setActivePage(next.id);
  };

  const setBoardColor = (color: string) => {
    const store = useDocumentStore.getState();
    if (!store.activePageId) return;
    const page = store.doc?.pages.find((p) => p.id === store.activePageId);
    if (!page) return;
    store.updatePage(page.id, { background: { ...page.background, color } }, 'Board background');
  };

  const btn = (active: boolean) =>
    `flex h-9 w-9 items-center justify-center rounded-md transition-colors ${
      active ? 'bg-white text-neutral-900' : 'text-neutral-200 hover:bg-white/10'
    }`;

  return (
    <>
      <div
        className="absolute left-1/2 top-3 z-30 flex -translate-x-1/2 items-center gap-1 rounded-full border border-white/15 bg-neutral-900/95 px-2 py-1.5 shadow-dialog"
        role="toolbar"
        aria-label="Teaching board toolbar"
      >
        <div className="flex items-center gap-1" role="group" aria-label="Board tools">
          {BOARD_TOOLS.map(({ id, label, Icon }) => (
            <button key={id} type="button" aria-label={label} title={label} aria-pressed={tool === id} onClick={() => setTool(id)} className={btn(tool === id)}>
              <Icon size={17} />
            </button>
          ))}
        </div>
        <span className="mx-1 h-6 w-px bg-white/15" aria-hidden="true" />
        <div className="flex items-center gap-1" role="group" aria-label="Ink color">
          {INK_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              aria-label={`Ink color ${c}`}
              title={c}
              aria-pressed={penColor.toUpperCase() === c.toUpperCase()}
              onClick={() => setColor(c)}
              className={`h-6 w-6 rounded-full border-2 transition-transform hover:scale-110 ${penColor.toUpperCase() === c.toUpperCase() ? 'border-white' : 'border-white/30'}`}
              style={{ background: c }}
            />
          ))}
        </div>
        <span className="mx-1 h-6 w-px bg-white/15" aria-hidden="true" />
        <div className="flex items-center gap-1" role="group" aria-label="Board color">
          {BOARD_COLORS.map(({ label, color }) => (
            <button
              key={color}
              type="button"
              aria-label={`${label} background`}
              title={label}
              aria-pressed={boardColor.toUpperCase() === color.toUpperCase()}
              onClick={() => setBoardColor(color)}
              className={`h-6 w-6 rounded-md border-2 ${boardColor.toUpperCase() === color.toUpperCase() ? 'border-white' : 'border-white/30'}`}
              style={{ background: color }}
            />
          ))}
        </div>
        <span className="mx-1 h-6 w-px bg-white/15" aria-hidden="true" />
        <button
          type="button"
          aria-label="Export board"
          title="Export (PDF, PPTX, images…)"
          onClick={() => openDialog('export')}
          className="flex h-9 items-center gap-1.5 rounded-md px-2.5 text-sm text-neutral-100 hover:bg-white/10"
        >
          <Download size={16} /> Export
        </button>
        <button
          type="button"
          aria-label="Exit teach mode (Esc)"
          title="Exit teach mode (Esc)"
          onClick={() => setBoardMode(false)}
          className={btn(false)}
        >
          <X size={17} />
        </button>
      </div>

      <div className="absolute bottom-3 left-1/2 z-30 flex -translate-x-1/2 items-center gap-1 rounded-full border border-white/15 bg-neutral-900/95 px-2 py-1.5 shadow-dialog" role="group" aria-label="Board pages">
        <button type="button" aria-label="Previous board page" disabled={pageIndex <= 0} onClick={() => stepPage(-1)} className={`${btn(false)} disabled:opacity-30`}>
          <ChevronLeft size={17} />
        </button>
        <span className="min-w-14 text-center text-sm tabular-nums text-neutral-100" aria-live="polite">
          {pageCount === 0 ? '0 / 0' : `${pageIndex + 1} / ${pageCount}`}
        </span>
        <button type="button" aria-label="Next board page" disabled={pageIndex >= pageCount - 1} onClick={() => stepPage(1)} className={`${btn(false)} disabled:opacity-30`}>
          <ChevronRight size={17} />
        </button>
      </div>
      <p className="pointer-events-none absolute bottom-3 left-3 z-30 text-xs text-white/50">Esc exits · hold Space to pan · scroll to zoom</p>
    </>
  );
}
