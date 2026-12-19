// Page / slide navigator strip: live canvas thumbnails, click to activate,
// HTML5 drag reordering, add / duplicate / delete. Thumbnails re-render
// (debounced) from the same renderer the editor uses.

import { useEffect, useRef, useState } from 'react';
import { CopyPlus, Plus, Trash2 } from 'lucide-react';
import { useDocumentStore } from '../stores/documentStore';
import type { SketrixDocument, SketrixPage } from '../types';
import { renderPageThumbnail } from '../canvas/renderer';

interface ThumbProps {
  page: SketrixPage;
  doc: SketrixDocument;
  active: boolean;
  index: number;
  onSelect: (id: string) => void;
  onDuplicate: (id: string) => void;
  onDelete: (id: string) => void;
  dragIndex: number | null;
  onDragStart: (index: number) => void;
  onDragOver: (index: number) => void;
  onDrop: () => void;
}

function PageThumb({ page, doc, active, index, onSelect, onDuplicate, onDelete, dragIndex, onDragStart, onDragOver, onDrop }: ThumbProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [hover, setHover] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const timer = window.setTimeout(() => {
      renderPageThumbnail(canvas, page, doc, 132, 84);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [page, doc]);

  const label = page.title?.trim() ? page.title : `Page ${index + 1}`;
  return (
    <div
      className="group relative flex shrink-0 flex-col items-center gap-1"
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      <button
        type="button"
        draggable
        aria-label={`${label}${active ? ' (active)' : ''}`}
        aria-current={active}
        onDragStart={(e) => { onDragStart(index); e.dataTransfer.effectAllowed = 'move'; }}
        onDragOver={(e) => { e.preventDefault(); onDragOver(index); }}
        onDrop={(e) => { e.preventDefault(); onDrop(); }}
        onClick={() => onSelect(page.id)}
        className={`flex h-[68px] w-[104px] items-center justify-center overflow-hidden rounded-md border bg-white shadow-panel transition ${
          active ? 'border-accent ring-2 ring-accent' : 'border-line hover:border-strong'
        } ${dragIndex === index ? 'opacity-50' : ''}`}
      >
        <canvas ref={canvasRef} aria-hidden="true" />
      </button>
      <span className={`max-w-[104px] truncate text-2xs ${active ? 'font-semibold text-accent' : 'text-muted'}`}>
        {index + 1}. {label}
      </span>
      {hover && (
        <span className="absolute right-0.5 top-0.5 flex gap-0.5">
          <button
            type="button"
            aria-label={`Duplicate ${label}`}
            title="Duplicate page"
            className="flex h-5 w-5 items-center justify-center rounded bg-surface/90 text-muted shadow-panel hover:text-ink"
            onClick={() => onDuplicate(page.id)}
          >
            <CopyPlus size={12} />
          </button>
          <button
            type="button"
            aria-label={`Delete ${label}`}
            title="Delete page"
            className="flex h-5 w-5 items-center justify-center rounded bg-surface/90 text-muted shadow-panel hover:text-danger"
            onClick={() => onDelete(page.id)}
          >
            <Trash2 size={12} />
          </button>
        </span>
      )}
    </div>
  );
}

export function PageNavigator() {
  const doc = useDocumentStore((s) => s.doc);
  const activePageId = useDocumentStore((s) => s.activePageId);
  const setActivePage = useDocumentStore((s) => s.setActivePage);
  const addPage = useDocumentStore((s) => s.addPage);
  const duplicatePage = useDocumentStore((s) => s.duplicatePage);
  const deletePage = useDocumentStore((s) => s.deletePage);
  const reorderPages = useDocumentStore((s) => s.reorderPages);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);

  if (!doc) return null;
  const word = doc.workspace === 'presentation' ? 'Slide' : doc.workspace === 'pdf' ? 'PDF page' : 'Page';

  const handleDrop = () => {
    if (dragIndex !== null && overIndex !== null && dragIndex !== overIndex) {
      reorderPages(dragIndex, overIndex);
    }
    setDragIndex(null);
    setOverIndex(null);
  };

  return (
    <section aria-label={`${word} navigator`} className="shrink-0 border-t border-line bg-panel px-3 pb-2 pt-1.5">
      <div className="mb-1.5 flex items-center gap-2">
        <h2 className="text-2xs font-semibold uppercase tracking-wide text-faint">
          {word}s · {doc.pages.length}
        </h2>
        <span className="text-2xs text-faint">Drag thumbnails to reorder</span>
      </div>
      <div className="sk-scroll flex items-start gap-2.5 overflow-x-auto pb-1">
        {doc.pages.map((page, i) => (
          <PageThumb
            key={page.id}
            page={page}
            doc={doc}
            index={i}
            active={page.id === activePageId}
            onSelect={setActivePage}
            onDuplicate={duplicatePage}
            onDelete={deletePage}
            dragIndex={dragIndex}
            onDragStart={setDragIndex}
            onDragOver={setOverIndex}
            onDrop={handleDrop}
          />
        ))}
        <button
          type="button"
          aria-label={`Add ${word.toLowerCase()}`}
          title={`Add ${word.toLowerCase()}`}
          onClick={() => addPage()}
          className="mt-0.5 flex h-[68px] w-[52px] shrink-0 flex-col items-center justify-center gap-1 rounded-md border border-dashed border-line text-muted transition-colors hover:border-accent hover:text-accent"
        >
          <Plus size={18} />
          <span className="text-2xs">Add</span>
        </button>
      </div>
    </section>
  );
}
