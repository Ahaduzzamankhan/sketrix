// Canvas host: owns the <canvas> element and the CanvasEngine lifecycle,
// attaches rendered PDF page bitmaps, overlays the text editor for the
// object currently being edited, provides the right-click context menu and
// drag-and-drop file import. Pointer drawing never touches React state:
// the engine talks to the stores directly.

import { useCallback, useEffect, useRef, useState } from 'react';
import { CanvasEngine } from '../canvas/engine';
import { registerEngine, unregisterEngine, getEngine } from '../canvas/engineRegistry';
import { useDocumentStore, selectActivePage } from '../stores/documentStore';
import { useToolStore } from '../stores/toolStore';
import { useWorkspaceStore } from '../stores/workspaceStore';
import { plainTextFromParagraphs, paragraphsFromPlainText } from '../document-editor/factories';
import { hitTestObjects } from '../canvas/geometry';
import { getPdfForAsset, renderPdfPageBitmap } from '../pdf-viewer/pdfService';
import { importFiles, insertImageFile } from '../services/documentActions';
import type { SketrixObject } from '../types';

interface MenuState {
  left: number;
  top: number;
  worldX: number;
  worldY: number;
}

function ContextMenu({ menu, onClose }: { menu: MenuState; onClose: () => void }) {
  const selection = useDocumentStore((s) => s.selection);
  const clipboard = useDocumentStore((s) => s.clipboard);
  const store = useDocumentStore.getState();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    const onResize = () => onClose();
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
    };
  }, [onClose]);

  const hasSel = selection.length > 0;
  const left = Math.min(menu.left, window.innerWidth - 240);
  const top = Math.min(menu.top, window.innerHeight - 420);

  const item = (label: string, run: () => void, disabled = false, danger = false) => (
    <button
      key={label}
      type="button"
      disabled={disabled}
      onClick={() => { run(); onClose(); }}
      className={`block w-full rounded px-2.5 py-1.5 text-left text-sm disabled:cursor-not-allowed disabled:opacity-40 ${
        danger ? 'text-danger hover:bg-danger-soft' : 'text-ink hover:bg-hover'
      }`}
    >
      {label}
    </button>
  );
  const sep = (key: string) => <div key={key} className="my-1 h-px bg-line" />;

  return (
    <>
      <div className="fixed inset-0 z-40" onClick={onClose} onContextMenu={(e) => { e.preventDefault(); onClose(); }} aria-hidden="true" />
      <div
        role="menu"
        aria-label="Canvas context menu"
        className="sk-anim-pop fixed z-50 w-[220px] rounded-lg border border-line bg-elevated p-1.5 shadow-dialog"
        style={{ left, top }}
      >
        {item('Cut', () => store.cutSelection(), !hasSel)}
        {item('Copy', () => store.copySelection(), !hasSel)}
        {item('Paste', () => store.paste(), !clipboard || clipboard.length === 0)}
        {item('Duplicate', () => store.duplicateSelection(), !hasSel)}
        {item('Delete', () => store.deleteSelection(), !hasSel, true)}
        {sep('s1')}
        {item('Select all', () => store.selectAll())}
        {sep('s2')}
        {item('Group', () => store.groupSelection(), selection.length < 2)}
        {item('Ungroup', () => store.ungroupSelection(), !hasSel)}
        {item('Lock / unlock', () => {
          const page = selectActivePage(store);
          const first = page?.objects.find((o) => store.selection.includes(o.id));
          store.lockSelection(first ? !first.locked : true);
        }, !hasSel)}
        {sep('s3')}
        {item('Bring to front', () => store.reorderSelection('front'), !hasSel)}
        {item('Bring forward', () => store.reorderSelection('forward'), !hasSel)}
        {item('Send backward', () => store.reorderSelection('backward'), !hasSel)}
        {item('Send to back', () => store.reorderSelection('back'), !hasSel)}
        {sep('s4')}
        {item('Align left', () => store.alignSelection('left'), selection.length < 2)}
        {item('Align center horizontally', () => store.alignSelection('hcenter'), selection.length < 2)}
        {item('Align right', () => store.alignSelection('right'), selection.length < 2)}
        {item('Align top', () => store.alignSelection('top'), selection.length < 2)}
        {item('Align center vertically', () => store.alignSelection('vcenter'), selection.length < 2)}
        {item('Align bottom', () => store.alignSelection('bottom'), selection.length < 2)}
        {sep('s5')}
        {item('Fit page to window', () => getEngine()?.fitPage())}
        {item('Zoom to selection', () => getEngine()?.zoomToSelection(), !hasSel)}
      </div>
    </>
  );
}

function TextEditOverlay() {
  const editingId = useDocumentStore((s) => s.editingTextId);
  const doc = useDocumentStore((s) => s.doc);
  const activePageId = useDocumentStore((s) => s.activePageId);
  const view = useWorkspaceStore((s) => s.view);
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (editingId && ref.current) {
      ref.current.focus();
      ref.current.select();
    }
  }, [editingId]);

  if (!editingId || !doc) return null;
  const page = doc.pages.find((p) => p.id === activePageId);
  const obj = page?.objects.find((o) => o.id === editingId);
  if (!obj || (obj.type !== 'text' && obj.type !== 'sticky' && obj.type !== 'shape')) return null;

  const value: string =
    obj.type === 'text' ? plainTextFromParagraphs(obj.content.paragraphs)
    : obj.type === 'sticky' ? obj.text
    : obj.text ?? '';
  const scale = view.scale;
  const cx = (obj.x + obj.width / 2 - view.x) * scale;
  const cy = (obj.y + obj.height / 2 - view.y) * scale;

  const style: React.CSSProperties = {
    left: cx,
    top: cy,
    width: Math.max(48, obj.width * scale),
    minHeight: Math.max(32, obj.height * scale),
    transform: `translate(-50%, -50%) rotate(${obj.rotation}deg)`,
    fontSize: obj.type === 'text' ? obj.style.fontSize * scale : obj.type === 'sticky' ? obj.style.fontSize * scale : 16 * scale,
    lineHeight: obj.type === 'text' ? obj.style.lineHeight : 1.35,
    fontFamily: obj.type === 'text' ? obj.style.fontFamily : obj.type === 'sticky' ? obj.style.fontFamily : 'Inter, sans-serif',
    fontWeight: obj.type === 'text' && obj.style.bold ? 700 : obj.type === 'sticky' ? 500 : 400,
    fontStyle: obj.type === 'text' && obj.style.italic ? 'italic' : 'normal',
    textDecoration: obj.type === 'text' && obj.style.underline ? 'underline' : 'none',
    color: obj.type === 'text' ? obj.style.color : obj.type === 'sticky' ? obj.style.textColor : '#111827',
    background: obj.type === 'text' ? (obj.style.backgroundColor ?? 'transparent') : obj.type === 'sticky' ? obj.style.fill : 'transparent',
    textAlign: obj.type === 'text' ? (obj.content.paragraphs[0]?.align ?? 'left') : obj.type === 'shape' ? 'center' : 'left',
  };

  const onChange = (text: string) => {
    useDocumentStore.getState().updateEditingObject((o: SketrixObject) => {
      if (o.type === 'text') return { ...o, content: { paragraphs: paragraphsFromPlainText(text, o.style) } };
      if (o.type === 'sticky') return { ...o, text };
      if (o.type === 'shape') return { ...o, text };
      return o;
    });
  };

  return (
    <textarea
      ref={ref}
      aria-label="Edit text"
      className="absolute z-20 resize-none overflow-hidden rounded-sm border border-accent bg-transparent p-1 shadow-none outline-none"
      style={style}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onBlur={() => useDocumentStore.getState().endTextEdit(true)}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          useDocumentStore.getState().endTextEdit(true);
        }
      }}
    />
  );
}

export function CanvasHost() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const importInputRef = useRef<HTMLInputElement>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const docId = useDocumentStore((s) => s.doc?.id ?? null);
  const activePageId = useDocumentStore((s) => s.activePageId);
  const pdfRef = useDocumentStore((s) => {
    const page = s.doc?.pages.find((p) => p.id === s.activePageId);
    return page?.pdf ?? null;
  });
  const pdfAssetUrl = useDocumentStore((s) => {
    const page = s.doc?.pages.find((p) => p.id === s.activePageId);
    return page?.pdf ? s.doc?.assets[page.pdf.assetId]?.dataUrl ?? null : null;
  });
  const docWidth = useDocumentStore((s) => s.doc?.width ?? 1280);
  const docHeight = useDocumentStore((s) => s.doc?.height ?? 720);

  // Engine lifecycle (once per mount).
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const engine = new CanvasEngine(canvas, {
      onContextMenu: (info) => {
        const rect = canvas.getBoundingClientRect();
        const store = useDocumentStore.getState();
        const page = selectActivePage(store);
        if (page) {
          const hit = hitTestObjects(page.objects, { x: info.worldX, y: info.worldY }, 6 / Math.max(0.05, engine.cam.scale), true);
          if (hit && !store.selection.includes(hit.id)) {
            store.setSelection(store.expandSelectionWithGroups([hit.id]));
          }
        }
        setMenu({
          left: rect.left + info.screenX,
          top: rect.top + info.screenY,
          worldX: info.worldX,
          worldY: info.worldY,
        });
      },
      onRequestImage: () => imageInputRef.current?.click(),
    });
    registerEngine(engine);
    return () => {
      unregisterEngine(engine);
      engine.destroy();
    };
  }, []);

  // Render the active PDF page bitmap and hand it to the engine.
  useEffect(() => {
    const engine = getEngine();
    if (!engine || !activePageId || !pdfRef || !pdfAssetUrl) return;
    let cancelled = false;
    void (async () => {
      try {
        const pdf = await getPdfForAsset(pdfRef.assetId, pdfAssetUrl);
        const bitmap = await renderPdfPageBitmap(pdf, pdfRef.pageNumber, docWidth, docHeight, 2);
        if (!cancelled) engine.attachPdfBitmap(activePageId, bitmap);
      } catch (err) {
        useWorkspaceStore.getState().toast('error', `Could not render PDF page: ${err instanceof Error ? err.message : String(err)}`);
      }
    })();
    return () => {
      cancelled = true;
      engine.attachPdfBitmap(activePageId, null);
    };
  }, [activePageId, pdfRef?.assetId, pdfRef?.pageNumber, pdfAssetUrl, docWidth, docHeight, docId]);

  // Browser import picker trigger (dispatched by openFilePicker).
  useEffect(() => {
    const handler = () => importInputRef.current?.click();
    window.addEventListener('sketrix:open-import', handler);
    return () => window.removeEventListener('sketrix:open-import', handler);
  }, []);

  const worldFromClient = useCallback((clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    const engine = getEngine();
    if (!canvas || !engine) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    return {
      x: engine.cam.x + sx / engine.cam.scale,
      y: engine.cam.y + sy / engine.cam.scale,
    };
  }, []);

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragActive(false);
    const files = e.dataTransfer.files;
    if (!files || files.length === 0) return;
    const allImages = Array.from(files).every((f) => f.type.startsWith('image/'));
    if (allImages) {
      void importFiles(files, worldFromClient(e.clientX, e.clientY));
    } else {
      void importFiles(files);
    }
  };

  return (
    <div
      className={`relative min-h-0 flex-1 overflow-hidden bg-canvas ${dragActive ? 'outline outline-2 -outline-offset-4 outline-accent' : ''}`}
      onDragOver={(e) => { e.preventDefault(); setDragActive(true); }}
      onDragLeave={() => setDragActive(false)}
      onDrop={onDrop}
    >
      <canvas ref={canvasRef} className="sk-canvas absolute inset-0 h-full w-full" aria-label="Drawing canvas" />
      <TextEditOverlay />
      {dragActive && (
        <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-accent-soft/40">
          <span className="rounded-lg bg-surface px-4 py-2 text-sm font-medium text-ink shadow-float">
            Drop to import — images land here, documents open as new files
          </span>
        </div>
      )}
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        aria-hidden="true"
        tabIndex={-1}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) {
            void insertImageFile(file).then(() => useToolStore.getState().setTool('select'));
          }
        }}
      />
      <input
        ref={importInputRef}
        type="file"
        multiple
        accept=".sketrix,.json,.pdf,.png,.jpg,.jpeg,.webp,.gif,.svg,.bmp,.pptx,.ppt,.pptm,.potx,.docx,.txt,.md,.markdown,.html"
        className="hidden"
        aria-hidden="true"
        tabIndex={-1}
        onChange={(e) => {
          const files = e.target.files;
          e.target.value = '';
          if (files && files.length > 0) void importFiles(files);
        }}
      />
    </div>
  );
}
