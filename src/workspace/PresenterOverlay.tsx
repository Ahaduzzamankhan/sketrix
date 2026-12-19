// Presenter mode: full-screen view of the active page/slide driven by a
// second CanvasEngine in 'present' mode (laser / spotlight / live pen ink),
// with previous/next navigation, elapsed timer, speaker notes and blank
// screen. Keyboard: arrows/Space navigate, B blanks, Esc exits.

import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, EyeOff, NotebookPen, PenLine, Timer, X, Zap, Flashlight, MousePointer2 } from 'lucide-react';
import { CanvasEngine } from '../canvas/engine';
import { useDocumentStore } from '../stores/documentStore';
import { useWorkspaceStore } from '../stores/workspaceStore';
import { getPdfForAsset, renderPdfPageBitmap } from '../pdf-viewer/pdfService';

function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

const PRESENT_TOOLS: { id: 'none' | 'laser' | 'spotlight' | 'pen'; label: string; Icon: typeof MousePointer2 }[] = [
  { id: 'none', label: 'Navigate (tap edges)', Icon: MousePointer2 },
  { id: 'laser', label: 'Laser pointer', Icon: Zap },
  { id: 'spotlight', label: 'Spotlight', Icon: Flashlight },
  { id: 'pen', label: 'Pen (live ink, not saved)', Icon: PenLine },
];

export function PresenterOverlay() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<CanvasEngine | null>(null);
  const presenter = useWorkspaceStore((s) => s.presenter);
  const stopPresenter = useWorkspaceStore((s) => s.stopPresenter);
  const setPresenterIndex = useWorkspaceStore((s) => s.setPresenterIndex);
  const patchPresenter = useWorkspaceStore((s) => s.patchPresenter);
  const pages = useDocumentStore((s) => s.doc?.pages ?? []);
  const docWidth = useDocumentStore((s) => s.doc?.width ?? 1280);
  const docHeight = useDocumentStore((s) => s.doc?.height ?? 720);
  const pdfRef = useDocumentStore((s) => {
    const page = s.doc?.pages.find((p) => p.id === s.activePageId);
    return page?.pdf ?? null;
  });
  const pdfAssetUrl = useDocumentStore((s) => {
    const page = s.doc?.pages.find((p) => p.id === s.activePageId);
    return page?.pdf ? s.doc?.assets[page.pdf.assetId]?.dataUrl ?? null : null;
  });
  const activePageId = useDocumentStore((s) => s.activePageId);
  const [now, setNow] = useState(Date.now());

  // Keep the document's active page in sync with the presenter index.
  useEffect(() => {
    const page = pages[presenter.index];
    if (page && page.id !== activePageId) {
      useDocumentStore.getState().setActivePage(page.id);
    }
  }, [presenter.index, pages, activePageId]);

  // Timer ticker.
  useEffect(() => {
    if (!presenter.showTimer) return;
    const id = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(id);
  }, [presenter.showTimer]);

  // Present-mode engine lifecycle.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const engine = new CanvasEngine(canvas, {
      mode: 'present',
      onPresenterTap: (fractionX) => {
        const ws = useWorkspaceStore.getState();
        const count = useDocumentStore.getState().doc?.pages.length ?? 1;
        if (fractionX < 0.3) ws.setPresenterIndex(Math.max(0, ws.presenter.index - 1));
        else if (fractionX > 0.7) ws.setPresenterIndex(Math.min(count - 1, ws.presenter.index + 1));
      },
    });
    engineRef.current = engine;
    return () => {
      engine.destroy();
      engineRef.current = null;
    };
  }, []);

  // PDF bitmap for the presenting page.
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || !activePageId || !pdfRef || !pdfAssetUrl) return;
    let cancelled = false;
    void (async () => {
      try {
        const pdf = await getPdfForAsset(pdfRef.assetId, pdfAssetUrl);
        const bitmap = await renderPdfPageBitmap(pdf, pdfRef.pageNumber, docWidth, docHeight, 2);
        if (!cancelled) engine.attachPdfBitmap(activePageId, bitmap);
      } catch {
        // Annotation ink still presents; the missing background is surfaced by the editor.
      }
    })();
    return () => {
      cancelled = true;
      engine.attachPdfBitmap(activePageId, null);
    };
  }, [activePageId, pdfRef?.assetId, pdfRef?.pageNumber, pdfAssetUrl, docWidth, docHeight]);

  const currentPage = pages[presenter.index];
  const count = pages.length;

  return (
    <div className="fixed inset-0 z-[70] flex flex-col bg-black text-white" role="dialog" aria-label="Presentation mode">
      <div className="relative min-h-0 flex-1">
        <canvas ref={canvasRef} className="sk-canvas absolute inset-0 h-full w-full" aria-label="Presentation canvas" />
        {presenter.blank && (
          <button type="button" aria-label="Blank screen. Activate to unblank." className="absolute inset-0 z-10 bg-black" onClick={() => patchPresenter({ blank: false })} />
        )}
      </div>

      {presenter.showNotes && (
        <div className="max-h-36 shrink-0 overflow-y-auto border-t border-white/20 bg-neutral-900 px-5 py-3">
          <p className="mb-1 text-2xs font-semibold uppercase tracking-wide text-neutral-400">Speaker notes</p>
          <p className="whitespace-pre-wrap text-sm text-neutral-100">{currentPage?.notes?.trim() ? currentPage.notes : 'No notes for this page.'}</p>
        </div>
      )}

      <div className="flex h-14 shrink-0 flex-wrap items-center gap-2 border-t border-white/15 bg-neutral-950 px-3">
        <button type="button" aria-label="Exit presentation (Esc)" title="Exit (Esc)" onClick={stopPresenter}
          className="flex h-9 w-9 items-center justify-center rounded-md hover:bg-white/10">
          <X size={18} />
        </button>
        <button type="button" aria-label="Previous page" disabled={presenter.index <= 0}
          onClick={() => setPresenterIndex(Math.max(0, presenter.index - 1))}
          className="flex h-9 w-9 items-center justify-center rounded-md hover:bg-white/10 disabled:opacity-30">
          <ChevronLeft size={18} />
        </button>
        <span className="min-w-16 text-center text-sm tabular-nums" aria-live="polite">
          {count === 0 ? '0 / 0' : `${presenter.index + 1} / ${count}`}
        </span>
        <button type="button" aria-label="Next page" disabled={presenter.index >= count - 1}
          onClick={() => setPresenterIndex(Math.min(count - 1, presenter.index + 1))}
          className="flex h-9 w-9 items-center justify-center rounded-md hover:bg-white/10 disabled:opacity-30">
          <ChevronRight size={18} />
        </button>

        <span className="mx-1 h-6 w-px bg-white/20" />
        <div className="flex items-center gap-1" role="group" aria-label="Presenter tool">
          {PRESENT_TOOLS.map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              aria-label={label}
              title={label}
              aria-pressed={presenter.tool === id}
              onClick={() => patchPresenter({ tool: id })}
              className={`flex h-9 w-9 items-center justify-center rounded-md ${presenter.tool === id ? 'bg-white text-black' : 'hover:bg-white/10'}`}
            >
              <Icon size={17} />
            </button>
          ))}
          {presenter.tool === 'pen' && (
            <span className="ml-1 flex items-center gap-1" role="group" aria-label="Pen color">
              {['#EF4444', '#2563EB', '#111827', '#F59E0B'].map((c) => (
                <button
                  key={c}
                  type="button"
                  aria-label={`Pen color ${c}`}
                  onClick={() => patchPresenter({ penColor: c })}
                  className={`h-6 w-6 rounded-full border-2 ${presenter.penColor === c ? 'border-white' : 'border-white/30'}`}
                  style={{ background: c }}
                />
              ))}
            </span>
          )}
          {presenter.tool === 'laser' && (
            <span className="ml-1 flex items-center gap-1" role="group" aria-label="Laser color">
              {['#EF4444', '#F59E0B', '#22C55E'].map((c) => (
                <button
                  key={c}
                  type="button"
                  aria-label={`Laser color ${c}`}
                  onClick={() => patchPresenter({ penColor: c })}
                  className={`h-6 w-6 rounded-full border-2 ${presenter.penColor === c ? 'border-white' : 'border-white/30'}`}
                  style={{ background: c }}
                />
              ))}
            </span>
          )}
        </div>

        <span className="flex-1" />
        {presenter.showTimer && (
          <span className="flex items-center gap-1.5 font-mono text-sm tabular-nums" aria-label={`Elapsed ${formatElapsed(now - presenter.startedAt)}`}>
            <Timer size={15} /> {formatElapsed(now - presenter.startedAt)}
          </span>
        )}
        <button type="button" aria-label="Toggle timer" aria-pressed={presenter.showTimer} title="Timer"
          onClick={() => patchPresenter({ showTimer: !presenter.showTimer })}
          className={`flex h-9 w-9 items-center justify-center rounded-md ${presenter.showTimer ? 'bg-white/20' : 'hover:bg-white/10'}`}>
          <Timer size={16} />
        </button>
        <button type="button" aria-label="Toggle speaker notes" aria-pressed={presenter.showNotes} title="Speaker notes"
          onClick={() => patchPresenter({ showNotes: !presenter.showNotes })}
          className={`flex h-9 w-9 items-center justify-center rounded-md ${presenter.showNotes ? 'bg-white/20' : 'hover:bg-white/10'}`}>
          <NotebookPen size={16} />
        </button>
        <button type="button" aria-label="Blank screen (B)" aria-pressed={presenter.blank} title="Blank screen (B)"
          onClick={() => patchPresenter({ blank: !presenter.blank })}
          className={`flex h-9 w-9 items-center justify-center rounded-md ${presenter.blank ? 'bg-white/20' : 'hover:bg-white/10'}`}>
          <EyeOff size={16} />
        </button>
      </div>
    </div>
  );
}
