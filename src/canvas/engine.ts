// Canvas 2D drawing engine. Handles pointer/stylus input, all tools, transforms,
// selection handles, overlays, pan/zoom and presenter annotations.
// It never renders React components and never pushes view updates for every pointer move.

import type {
  ConnectorObject,
  ConnectorRouting,
  Rect,
  ShapeKind,
  ShapeStyle,
  SketrixDocument,
  SketrixObject,
  SketrixPage,
  StrokeObject,
  StrokePoint,
  StrokeStyle,
  ToolId,
} from '../types';
import { selectActivePage, useDocumentStore, type HistorySnapshot } from '../stores/documentStore';
import { useToolStore } from '../stores/toolStore';
import { useWorkspaceStore } from '../stores/workspaceStore';
import {
  createConnectorObject,
  createShapeObject,
  createStickyObject,
  createStrokeObject,
  createTextObject,
} from '../document-editor/factories';
import { TOOL_DEFS, defaultPenStyle, isLineTool, isWritingTool, shapeFromTool } from '../drawing-tools/presets';
import {
  boundsFromPoints,
  boundsOfObjects,
  getAnchorPoints,
  hitTestObject,
  hitTestObjects,
  inflateBounds,
  nearestAnchor,
  normalizeRect,
  objectAABB,
  objectCorners,
  objectIntersectsPolygon,
  objectIntersectsRect,
  rotateObjectAround,
  scaleObject,
  snapPointToObjects,
  snapValue,
  syncConnectorBounds,
  traceShapePath,
  translateObject,
  type AnchorCandidate,
  type Pt,
} from './geometry';
import { clearImageCache, drawObject, drawPageContent, onImagesChanged } from './renderer';
import { erasePixelsFromObjects, smoothPoints, stabilizePoint, strokeTouchesCircle } from './strokes';
import { recognizeShape } from './recognition';

export type EngineMode = 'edit' | 'present';

export interface EngineCallbacks {
  mode?: EngineMode;
  onContextMenu?: (info: { screenX: number; screenY: number; worldX: number; worldY: number }) => void;
  onRequestImage?: () => void;
  onPresenterTap?: (fractionX: number) => void;
}

type TPoint = 'pixel-eraser' | 'stroke-eraser' | 'object-eraser';
type HandleId = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'rotate';
type EffectiveTool = ToolId | 'none';

const HANDLE_SIGNS: Record<Exclude<HandleId, 'rotate'>, [number, number]> = {
  nw: [-1, -1],
  n: [0, -1],
  ne: [1, -1],
  e: [1, 0],
  se: [1, 1],
  s: [0, 1],
  sw: [-1, 1],
  w: [-1, 0],
};

const HANDLE_CURSORS: Record<HandleId, string> = {
  nw: 'nwse-resize',
  se: 'nwse-resize',
  ne: 'nesw-resize',
  sw: 'nesw-resize',
  n: 'ns-resize',
  s: 'ns-resize',
  e: 'ew-resize',
  w: 'ew-resize',
  rotate: 'grab',
};

type Interaction =
  | { kind: 'draw'; pointerId: number; mode: 'ink' | 'recognize'; points: StrokePoint[]; style: StrokeStyle; pointerType: string }
  | { kind: 'shape'; start: Pt; current: Pt; tool: ToolId; shift: boolean }
  | { kind: 'line'; start: Pt; current: Pt; routing: ConnectorRouting; arrowStart: boolean; arrowEnd: boolean; startSnap: AnchorCandidate | null; endSnap: AnchorCandidate | null; shift: boolean }
  | { kind: 'pan'; startScreen: Pt; startCam: Pt; moved: boolean }
  | { kind: 'move'; before: HistorySnapshot; startWorld: Pt; originals: SketrixObject[]; ids: string[]; moved: boolean }
  | { kind: 'resize'; before: HistorySnapshot; handle: HandleId; bounds: Rect; originals: SketrixObject[]; ids: string[]; moved: boolean }
  | { kind: 'rotate'; before: HistorySnapshot; center: Pt; startAngle: number; originals: SketrixObject[]; ids: string[]; moved: boolean }
  | { kind: 'marquee'; start: Pt; current: Pt; additive: boolean; baseSelection: string[] }
  | { kind: 'lasso'; points: Pt[]; additive: boolean; baseSelection: string[] }
  | { kind: 'erase'; before: HistorySnapshot; tool: TPoint; lastWorld: Pt; changed: boolean; radius: number; layerId: string }
  | { kind: 'laser' };

const MIN_SCALE = 0.05;
const MAX_SCALE = 16;

function hexToRgba(hex: string, alpha: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return `rgba(239,68,68,${alpha})`;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

function hiddenLayersOf(doc: SketrixDocument): Set<string> {
  return new Set(doc.layers.filter((l) => !l.visible || l.locked).map((l) => l.id));
}

function lockedLayersOf(doc: SketrixDocument): Set<string> {
  return new Set(doc.layers.filter((l) => l.locked).map((l) => l.id));
}

function isTransformable(obj: SketrixObject, lockedLayers: Set<string>): boolean {
  return !obj.locked && !lockedLayers.has(obj.layerId);
}

function shapeStyleFor(style: ShapeStyle): ShapeStyle {
  if (!style.fill && !style.stroke) return { ...style, stroke: '#2563EB' };
  return { ...style };
}

export class CanvasEngine {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private callbacks: EngineCallbacks;
  readonly mode: EngineMode;
  private dpr = 1;
  private w = 0;
  private h = 0;
  cam = { x: 0, y: 0, scale: 1 };
  private raf = 0;
  private dirty = true;
  private destroyed = false;
  private subs: (() => void)[] = [];
  private ro: ResizeObserver | null = null;

  private interaction: Interaction | null = null;
  private pointer = { x: 0, y: 0, inside: false, down: false };
  private spaceDown = false;
  private hoverCursor = '';
  private lastDocId: string | null = null;
  private lastPageId: string | null = null;
  private lastFitKey: string | null = null;
  private hasFitted = false;
  private freeform: { points: Pt[]; layerId: string } | null = null;
  private laserTrail: { x: number; y: number; t: number }[] = [];
  private anchorHover: AnchorCandidate[] = [];
  private pdfBitmaps = new Map<string, HTMLCanvasElement>();
  private presentStart: Pt | null = null;

  constructor(canvas: HTMLCanvasElement, callbacks: EngineCallbacks = {}) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context is not available');
    this.ctx = ctx;
    this.callbacks = callbacks;
    this.mode = callbacks.mode ?? 'edit';
    this.bind();
    this.subs.push(useDocumentStore.subscribe(() => this.onStoreChange()));
    this.subs.push(
      useToolStore.subscribe(() => {
        if (this.mode === 'edit') {
          if (useToolStore.getState().tool !== 'freeform' && this.freeform) this.cancelFreeform();
          if (this.laserTrail.length) this.invalidate();
          this.refreshCursor();
          this.invalidate();
        }
      }),
    );
    this.subs.push(
      useWorkspaceStore.subscribe((s, prev) => {
        if (s.presenter.active !== prev.presenter.active || s.presenter.tool !== prev.presenter.tool) {
          this.interaction = null;
          this.pointer.down = false;
          if (this.mode === 'present') this.fitPage();
          this.refreshCursor();
        }
      }),
    );
    this.subs.push(onImagesChanged(() => this.invalidate()));
    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => this.resize());
      this.ro.observe(canvas);
    }
    window.addEventListener('resize', this.onWindowResize);
    this.resize();
    this.syncDocument(true);
    this.loop = this.loop.bind(this);
    this.raf = requestAnimationFrame(this.loop);
  }

  destroy(): void {
    this.destroyed = true;
    cancelAnimationFrame(this.raf);
    this.unbind();
    this.ro?.disconnect();
    window.removeEventListener('resize', this.onWindowResize);
    for (const u of this.subs) u();
    this.subs = [];
  }

  // ------------------------------------------------------------------ store sync & sizing

  private onStoreChange(): void {
    this.syncDocument(false);
    this.invalidate();
  }

  private syncDocument(initial: boolean): void {
    const state = useDocumentStore.getState();
    const doc = state.doc;
    const page = selectActivePage(state);
    if (!doc || !page) {
      this.lastDocId = null;
      this.lastPageId = null;
      this.lastFitKey = null;
      this.interaction = null;
      this.freeform = null;
      return;
    }
    // Refit when the page frame itself changes (workspace switch, page-size
    // edit): without this the camera keeps the previous mode's framing and
    // fixed-size pages render anchored at the centre origin, clipped.
    const fitKey = [doc.id, page.id, doc.width, doc.height, doc.infinite ? 1 : 0, doc.workspace].join('|');
    if (fitKey !== this.lastFitKey) {
      const prev = (this.lastFitKey ?? '').split('|');
      const structural =
        this.lastFitKey === null ||
        prev[0] !== doc.id ||
        prev[2] !== String(doc.width) ||
        prev[3] !== String(doc.height) ||
        prev[4] !== (doc.infinite ? '1' : '0') ||
        prev[5] !== doc.workspace;
      this.lastFitKey = fitKey;
      if (structural && doc.id === this.lastDocId && this.w > 0) this.fitPage();
    }
    if (doc.id !== this.lastDocId) {
      this.lastDocId = doc.id;
      this.lastPageId = page.id;
      this.interaction = null;
      this.freeform = null;
      this.laserTrail = [];
      this.anchorHover = [];
      clearImageCache();
      this.hasFitted = false;
      if (this.w > 0) this.fitPage();
      return;
    }
    if (page.id !== this.lastPageId) {
      this.lastPageId = page.id;
      this.interaction = null;
      this.freeform = null;
      this.laserTrail = [];
      if (initial || !doc.infinite) this.fitPage();
    }
  }

  private onWindowResize = (): void => {
    this.resize();
  };

  private resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(1, rect.width);
    const h = Math.max(1, rect.height);
    const dpr = Math.min(2.5, window.devicePixelRatio || 1);
    const changed = w !== this.w || h !== this.h || dpr !== this.dpr;
    this.w = w;
    this.h = h;
    this.dpr = dpr;
    const pw = Math.round(w * dpr);
    const ph = Math.round(h * dpr);
    if (this.canvas.width !== pw) this.canvas.width = pw;
    if (this.canvas.height !== ph) this.canvas.height = ph;
    if ((!this.hasFitted || this.mode === 'present') && changed) this.fitPage();
    if (changed) this.invalidate();
  }

  fitPage(): void {
    if (this.w <= 1 || this.h <= 1) return;
    const state = useDocumentStore.getState();
    const doc = state.doc;
    const page = selectActivePage(state);
    if (!doc || !page) return;
    this.hasFitted = true;
    if (doc.infinite && this.mode === 'edit') {
      const scale = 1;
      this.cam = { x: -this.w / 2 / scale, y: -this.h / 2 / scale, scale };
    } else {
      const padX = this.mode === 'present' ? 0 : 72;
      const padY = this.mode === 'present' ? 0 : 72;
      const scale = Math.max(MIN_SCALE, Math.min(4, Math.min((this.w - padX) / doc.width, (this.h - padY) / doc.height)));
      this.cam = { x: doc.width / 2 - this.w / 2 / scale, y: doc.height / 2 - this.h / 2 / scale, scale };
    }
    this.invalidate();
  }

  zoomAt(sx: number, sy: number, factor: number): void {
    const scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, this.cam.scale * factor));
    if (scale === this.cam.scale) return;
    const wx = this.cam.x + sx / this.cam.scale;
    const wy = this.cam.y + sy / this.cam.scale;
    this.cam = { x: wx - sx / scale, y: wy - sy / scale, scale };
    this.invalidate();
  }

  zoomIn(): void {
    this.zoomAt(this.w / 2, this.h / 2, 1.2);
  }

  zoomOut(): void {
    this.zoomAt(this.w / 2, this.h / 2, 1 / 1.2);
  }

  zoomTo(scale: number): void {
    this.zoomAt(this.w / 2, this.h / 2, Math.max(MIN_SCALE, Math.min(MAX_SCALE, scale)) / this.cam.scale);
  }

  zoomToSelection(): boolean {
    const state = useDocumentStore.getState();
    const page = selectActivePage(state);
    if (!page || state.selection.length === 0) return false;
    const ids = new Set(state.selection);
    const objs = page.objects.filter((o) => ids.has(o.id));
    const b = boundsOfObjects(objs);
    if (!b) return false;
    const w = Math.max(b.w, 24);
    const h = Math.max(b.h, 24);
    const scale = Math.max(MIN_SCALE, Math.min(4, Math.min((this.w - 140) / w, (this.h - 140) / h)));
    const cx = b.x + b.w / 2;
    const cy = b.y + b.h / 2;
    this.cam = { x: cx - this.w / 2 / scale, y: cy - this.h / 2 / scale, scale };
    this.invalidate();
    return true;
  }

  attachPdfBitmap(pageId: string, bitmap: HTMLCanvasElement | null): void {
    if (bitmap) this.pdfBitmaps.set(pageId, bitmap);
    else this.pdfBitmaps.delete(pageId);
    this.invalidate();
  }

  clearPdfBitmaps(): void {
    this.pdfBitmaps.clear();
    this.invalidate();
  }

  invalidate(): void {
    this.dirty = true;
  }

  // ------------------------------------------------------------------ coordinate helpers

  toWorld(sx: number, sy: number): Pt {
    return { x: this.cam.x + sx / this.cam.scale, y: this.cam.y + sy / this.cam.scale };
  }

  toScreen(wx: number, wy: number): Pt {
    return { x: (wx - this.cam.x) * this.cam.scale, y: (wy - this.cam.y) * this.cam.scale };
  }

  private screenOfEvent(e: { clientX: number; clientY: number }): Pt {
    const r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private worldOfEvent(e: { clientX: number; clientY: number }): Pt {
    const s = this.screenOfEvent(e);
    return this.toWorld(s.x, s.y);
  }

  private updatePointer(e: PointerEvent | MouseEvent): Pt {
    const s = this.screenOfEvent(e);
    this.pointer.x = s.x;
    this.pointer.y = s.y;
    this.pointer.inside = s.x >= 0 && s.y >= 0 && s.x <= this.w && s.y <= this.h;
    return s;
  }

  private activeLayerId(): string {
    const state = useDocumentStore.getState();
    const doc = state.doc;
    if (!doc || doc.layers.length === 0) return 'layer-1';
    const wanted = useWorkspaceStore.getState().activeLayerId;
    const layer = wanted ? doc.layers.find((l) => l.id === wanted) : null;
    if (layer && layer.visible && !layer.locked) return layer.id;
    return (doc.layers.find((l) => l.visible && !l.locked) ?? doc.layers[0]).id;
  }

  private effectiveTool(): EffectiveTool {
    if (this.mode === 'present') {
      const p = useWorkspaceStore.getState().presenter.tool;
      if (p === 'pen') return 'ballpoint';
      if (p === 'laser') return 'laser';
      if (p === 'spotlight') return 'spotlight';
      return 'none';
    }
    return useToolStore.getState().tool;
  }

  private presentationPenStyle(): StrokeStyle {
    const p = useWorkspaceStore.getState().presenter;
    return { ...defaultPenStyle('ballpoint'), color: p.penColor, width: 3.5, smoothing: 0.5, stabilization: 0.25 };
  }

  // ------------------------------------------------------------------ events

  private bind(): void {
    const c = this.canvas;
    c.addEventListener('pointerdown', this.onPointerDown);
    c.addEventListener('pointermove', this.onPointerMove);
    c.addEventListener('pointerup', this.onPointerUp);
    c.addEventListener('pointercancel', this.onPointerCancel);
    c.addEventListener('pointerleave', this.onPointerLeave);
    c.addEventListener('wheel', this.onWheel, { passive: false });
    c.addEventListener('dblclick', this.onDblClick);
    c.addEventListener('contextmenu', this.onContextMenu);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
  }

  private unbind(): void {
    const c = this.canvas;
    c.removeEventListener('pointerdown', this.onPointerDown);
    c.removeEventListener('pointermove', this.onPointerMove);
    c.removeEventListener('pointerup', this.onPointerUp);
    c.removeEventListener('pointercancel', this.onPointerCancel);
    c.removeEventListener('pointerleave', this.onPointerLeave);
    c.removeEventListener('wheel', this.onWheel);
    c.removeEventListener('dblclick', this.onDblClick);
    c.removeEventListener('contextmenu', this.onContextMenu);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
  }

  private capture(e: PointerEvent): void {
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      // Pointer capture can fail for synthetic events; ignore.
    }
  }

  private release(e: PointerEvent): void {
    try {
      if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  }

  private isTypingTarget(e: Event): boolean {
    const t = e.target as HTMLElement | null;
    if (!t) return false;
    const tag = t.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t.isContentEditable;
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    if (this.mode !== 'edit') return;
    if (e.code === 'Space' && !this.isTypingTarget(e) && !useDocumentStore.getState().editingTextId) {
      if (!this.spaceDown) {
        this.spaceDown = true;
        this.refreshCursor();
      }
      if (!(e.target as HTMLElement)?.closest?.('button, [role="button"]')) e.preventDefault();
      return;
    }
    if (e.key === 'Escape') {
      if (this.freeform) {
        this.cancelFreeform();
        this.invalidate();
        return;
      }
      if (this.interaction) {
        this.cancelInteraction();
        this.invalidate();
      }
      return;
    }
    if (e.key === 'Enter' && this.freeform) {
      this.finishFreeform();
      this.invalidate();
    }
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    if (e.code === 'Space' && this.spaceDown) {
      this.spaceDown = false;
      this.refreshCursor();
    }
  };

  private onPointerLeave = (): void => {
    this.pointer.inside = false;
    this.hoverCursor = '';
    this.invalidate();
  };

  private onContextMenu = (e: MouseEvent): void => {
    if (this.mode === 'present') return;
    e.preventDefault();
    const store = useDocumentStore.getState();
    const page = selectActivePage(store);
    const doc = store.doc;
    if (!doc || !page) return;
    if (store.editingTextId) store.endTextEdit(true);
    const world = this.worldOfEvent(e);
    const hidden = hiddenLayersOf(doc);
    const hit = hitTestObjects(page.objects.filter((o) => !hidden.has(o.layerId)), world, 6 / this.cam.scale, true);
    if (hit && !store.selection.includes(hit.id)) {
      useDocumentStore.getState().setSelection(useDocumentStore.getState().expandSelectionWithGroups([hit.id]));
    }
    const s = this.screenOfEvent(e);
    this.callbacks.onContextMenu?.({ screenX: s.x, screenY: s.y, worldX: world.x, worldY: world.y });
  };

  private onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    if (this.mode === 'present') return;
    const s = this.screenOfEvent(e);
    if (e.shiftKey && !e.ctrlKey && !e.metaKey) {
      this.cam.x += e.deltaY / this.cam.scale;
      this.invalidate();
      return;
    }
    const factor = Math.exp(-e.deltaY * (e.ctrlKey || e.metaKey ? 0.01 : 0.0016));
    this.zoomAt(s.x, s.y, factor);
  };

  // ------------------------------------------------------------------ pointer down

  private onPointerDown = (e: PointerEvent): void => {
    if (this.mode === 'present') {
      this.presentDown(e);
      return;
    }
    if (e.button === 2) return;
    if (this.interaction) return;
    if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 1) return;

    let store = useDocumentStore.getState();
    if (store.editingTextId) {
      store.endTextEdit(true);
      store = useDocumentStore.getState();
    }
    const doc = store.doc;
    const page = selectActivePage(store);
    if (!doc || !page) return;
    const s = this.updatePointer(e);
    const world = this.toWorld(s.x, s.y);
    const tool = useToolStore.getState().tool;
    this.pointer.down = true;

    // Pan: space, hand tool, or middle mouse button.
    if (this.spaceDown || tool === 'hand' || e.button === 1) {
      this.interaction = { kind: 'pan', startScreen: { ...s }, startCam: { x: this.cam.x, y: this.cam.y }, moved: false };
      this.capture(e);
      this.refreshCursor();
      return;
    }

    // Selection handles take precedence over drawing tools: grabbing a corner
    // of the current selection resizes/rotates it instead of starting a stroke.
    if (this.tryBeginHandleDrag(e, s, world)) return;

    const ts = useToolStore.getState();
    const layerId = this.activeLayerId();

    // Writing tools.
    if (isWritingTool(tool) && tool !== 'laser') {
      const style: StrokeStyle = { ...ts.penStyle, tool };
      const pt = this.makeStrokePoint(e, world.x, world.y);
      this.interaction = { kind: 'draw', pointerId: e.pointerId, mode: 'ink', points: [pt], style, pointerType: e.pointerType };
      this.capture(e);
      this.invalidate();
      return;
    }
    if (tool === 'shape-recognition') {
      const style: StrokeStyle = { ...defaultPenStyle('ballpoint'), color: ts.shapeStyle.stroke ?? ts.penStyle.color, width: ts.penStyle.width };
      const pt = this.makeStrokePoint(e, world.x, world.y);
      this.interaction = { kind: 'draw', pointerId: e.pointerId, mode: 'recognize', points: [pt], style, pointerType: e.pointerType };
      this.capture(e);
      this.invalidate();
      return;
    }
    if (tool === 'laser') {
      this.interaction = { kind: 'laser' };
      this.capture(e);
      this.addLaserPoint(world);
      return;
    }

    // Shape tools.
    if (tool === 'freeform') {
      if (!this.freeform) {
        this.freeform = { points: [world], layerId };
      } else {
        const first = this.freeform.points[0];
        if (this.freeform.points.length >= 3 && Math.hypot(world.x - first.x, world.y - first.y) < 12 / this.cam.scale) {
          this.finishFreeform();
        } else {
          this.freeform.points.push(world);
        }
      }
      this.capture(e);
      this.invalidate();
      return;
    }
    if (isShapeToolId(tool)) {
      this.interaction = { kind: 'shape', start: world, current: world, tool, shift: e.shiftKey };
      this.capture(e);
      this.invalidate();
      return;
    }
    if (isLineTool(tool)) {
      const visibleObjects = page.objects.filter((o) => !hiddenLayersOf(doc).has(o.layerId));
      const snap = nearestAnchor(
        visibleObjects.filter((o) => o.type !== 'connector' && o.type !== 'stroke' && !o.locked),
        world,
        14 / this.cam.scale,
      );
      const start = snap ? { x: snap.x, y: snap.y } : world;
      const routing: ConnectorRouting = tool === 'connector' ? ts.connectorRouting : 'straight';
      const arrowStart = tool === 'doubleArrow' ? true : tool === 'connector' ? ts.connectorArrowStart : false;
      const arrowEnd = tool === 'line' ? false : tool === 'connector' ? ts.connectorArrowEnd : true;
      this.interaction = { kind: 'line', start, current: start, routing, arrowStart, arrowEnd, startSnap: snap, endSnap: null, shift: e.shiftKey };
      this.capture(e);
      this.invalidate();
      return;
    }

    // Erasers.
    if (tool === 'pixel-eraser' || tool === 'stroke-eraser' || tool === 'object-eraser') {
      const before = store.snapshot();
      if (!before) return;
      const radius = Math.max(2 / this.cam.scale, ts.eraserSize / 2 / this.cam.scale);
      this.interaction = { kind: 'erase', before, tool, lastWorld: world, changed: false, radius, layerId };
      this.capture(e);
      this.eraseAt(world, radius);
      this.invalidate();
      return;
    }

    // Selection tools.
    if (tool === 'lasso') {
      const additive = e.shiftKey;
      if (!additive) useDocumentStore.getState().clearSelection();
      this.interaction = { kind: 'lasso', points: [world], additive, baseSelection: additive ? store.selection : [] };
      this.capture(e);
      this.invalidate();
      return;
    }
    if (tool === 'select') {
      this.selectPointerDown(e, s, world);
      return;
    }

    // Insert tools.
    if (tool === 'text') {
      this.createTextAt(world);
      return;
    }
    if (tool === 'sticky') {
      const obj = createStickyObject({ x: world.x - 100, y: world.y - 80, text: '', style: { ...ts.stickyStyle }, layerId });
      store.addObjects([obj], 'Add sticky', true);
      useDocumentStore.getState().beginTextEdit(obj.id);
      useToolStore.getState().setTool('select');
      return;
    }
    if (tool === 'image') {
      this.callbacks.onRequestImage?.();
      return;
    }
  };

  /** If the press lands on a selection handle, begin resize/rotate. Returns true when handled. */
  private tryBeginHandleDrag(e: PointerEvent, s: Pt, world: Pt): boolean {
    const store = useDocumentStore.getState();
    const doc = store.doc;
    const page = selectActivePage(store);
    if (!doc || !page || store.selection.length === 0) return false;
    const lockedLayers = lockedLayersOf(doc);
    const selObjs = page.objects.filter((o) => store.selection.includes(o.id));
    const bounds = boundsOfObjects(selObjs);
    const transformable = selObjs.filter((o) => isTransformable(o, lockedLayers));
    if (!bounds || transformable.length === 0) return false;
    const handle = this.handleAt(s.x, s.y, bounds);
    if (!handle) return false;
    const before = store.snapshot();
    if (!before) return false;
    const ids = transformable.map((o) => o.id);
    this.capture(e);
    if (handle === 'rotate') {
      const center = { x: bounds.x + bounds.w / 2, y: bounds.y + bounds.h / 2 };
      this.interaction = { kind: 'rotate', before, center, startAngle: Math.atan2(world.y - center.y, world.x - center.x), originals: transformable, ids, moved: false };
    } else {
      this.interaction = { kind: 'resize', before, handle, bounds, originals: transformable, ids, moved: false };
    }
    this.refreshCursor();
    return true;
  }

  private selectPointerDown(e: PointerEvent, s: Pt, world: Pt): void {
    const store = useDocumentStore.getState();
    const doc = store.doc;
    const page = selectActivePage(store);
    if (!doc || !page) return;
    const lockedLayers = lockedLayersOf(doc);
    const hidden = hiddenLayersOf(doc);
    const zoom = this.cam.scale;

    if (this.tryBeginHandleDrag(e, s, world)) return;

    const hit = hitTestObjects(page.objects.filter((o) => !hidden.has(o.layerId)), world, 6 / zoom, true);
    if (hit) {
      const expanded = store.expandSelectionWithGroups([hit.id]);
      if (e.shiftKey) {
        if (store.selection.includes(hit.id)) {
          useDocumentStore.getState().setSelection(store.selection.filter((id) => !expanded.includes(id)));
          return;
        }
        useDocumentStore.getState().setSelection([...new Set([...store.selection, ...expanded])]);
      } else if (!store.selection.some((id) => expanded.includes(id))) {
        useDocumentStore.getState().setSelection(expanded);
      }
      const now = useDocumentStore.getState();
      const before = now.snapshot();
      const activePage = selectActivePage(now);
      if (!before || !activePage) return;
      const objs = activePage.objects.filter((o) => now.selection.includes(o.id) && isTransformable(o, lockedLayers));
      if (objs.length === 0) return;
      this.interaction = { kind: 'move', before, startWorld: world, originals: objs, ids: objs.map((o) => o.id), moved: false };
      this.capture(e);
      return;
    }

    const additive = e.shiftKey || e.ctrlKey || e.metaKey;
    if (!additive) useDocumentStore.getState().clearSelection();
    this.interaction = { kind: 'marquee', start: world, current: world, additive, baseSelection: additive ? store.selection : [] };
    this.capture(e);
    this.invalidate();
  }

  private makeStrokePoint(e: PointerEvent, x: number, y: number): StrokePoint {
    const isPen = e.pointerType === 'pen';
    const p = isPen ? Math.max(0.05, Math.min(1, e.pressure > 0 ? e.pressure : 0.5)) : e.pointerType === 'touch' ? 0.5 : 0.5;
    const pt: StrokePoint = { x, y, p, t: Date.now() };
    if (isPen && (e.tiltX || e.tiltY)) {
      pt.tx = e.tiltX;
      pt.ty = e.tiltY;
    }
    return pt;
  }

  private createTextAt(world: Pt): void {
    const ts = useToolStore.getState();
    const store = useDocumentStore.getState();
    const obj = createTextObject({
      x: world.x,
      y: Math.max(0, world.y - ts.textStyle.fontSize * 0.6),
      width: 360,
      text: '',
      style: { ...ts.textStyle },
      layerId: this.activeLayerId(),
    });
    store.beginNewText(obj);
  }

  // ------------------------------------------------------------------ pointer move

  private onPointerMove = (e: PointerEvent): void => {
    if (this.mode === 'present') {
      this.presentMove(e);
      return;
    }
    const s = this.updatePointer(e);
    const world = this.toWorld(s.x, s.y);
    const tool = useToolStore.getState().tool;
    const inter = this.interaction;

    if (!inter) {
      if (tool === 'laser') {
        this.addLaserPoint(world);
      }
      this.updateHover(e, world, tool);
      if (tool === 'spotlight' || tool === 'laser' || tool === 'pixel-eraser' || tool === 'stroke-eraser' || tool === 'object-eraser') this.invalidate();
      return;
    }

    switch (inter.kind) {
      case 'pan': {
        const dx = s.x - inter.startScreen.x;
        const dy = s.y - inter.startScreen.y;
        if (Math.abs(dx) + Math.abs(dy) > 1) inter.moved = true;
        this.cam.x = inter.startCam.x - dx / this.cam.scale;
        this.cam.y = inter.startCam.y - dy / this.cam.scale;
        this.invalidate();
        break;
      }
      case 'draw': {
        const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
        const list = events.length > 0 ? events : [e];
        for (const ce of list) {
          const w = this.toWorld(ce.clientX - this.canvas.getBoundingClientRect().left, ce.clientY - this.canvas.getBoundingClientRect().top);
          const pt = this.makeStrokePoint(ce, w.x, w.y);
          const last = inter.points[inter.points.length - 1];
          const next = stabilizePoint(last, pt, inter.style.stabilization);
          if (Math.hypot(next.x - last.x, next.y - last.y) >= 0.6) inter.points.push(next);
          if (inter.points.length >= 8000) break;
        }
        this.invalidate();
        break;
      }
      case 'shape': {
        inter.shift = e.shiftKey;
        let current = world;
        if (inter.shift) {
          const dx = world.x - inter.start.x;
          const dy = world.y - inter.start.y;
          const size = Math.max(Math.abs(dx), Math.abs(dy));
          current = { x: inter.start.x + Math.sign(dx || 1) * size, y: inter.start.y + Math.sign(dy || 1) * size };
        }
        inter.current = current;
        this.invalidate();
        break;
      }
      case 'line': {
        inter.shift = e.shiftKey;
        let target = world;
        if (e.shiftKey) {
          const dx = world.x - inter.start.x;
          const dy = world.y - inter.start.y;
          const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
          const len = Math.hypot(dx, dy);
          target = { x: inter.start.x + Math.cos(ang) * len, y: inter.start.y + Math.sin(ang) * len };
        }
        const store = useDocumentStore.getState();
        const doc = store.doc;
        const page = selectActivePage(store);
        if (doc && page) {
          const hidden = hiddenLayersOf(doc);
          const targets = page.objects.filter((o) => !hidden.has(o.layerId) && o.type !== 'connector' && o.type !== 'stroke' && !o.locked);
          const snap = nearestAnchor(targets, target, 14 / this.cam.scale, inter.startSnap ? [inter.startSnap.objectId] : []);
          if (snap) {
            inter.endSnap = snap;
            inter.current = { x: snap.x, y: snap.y };
          } else {
            inter.endSnap = null;
            inter.current = target;
          }
        }
        this.invalidate();
        break;
      }
      case 'move': {
        let dx = world.x - inter.startWorld.x;
        let dy = world.y - inter.startWorld.y;
        if (e.shiftKey) {
          if (Math.abs(dx) > Math.abs(dy)) dy = 0;
          else dx = 0;
        }
        const store = useDocumentStore.getState();
        const page = selectActivePage(store);
        const doc = store.doc;
        if (!page || !doc) break;
        const base = boundsOfObjects(inter.originals);
        if (base) {
          if (doc.settings.gridSnap) {
            const grid = Math.max(4, page.background.gridSize || 24);
            dx += snapValue(base.x + dx, grid) - (base.x + dx);
            dy += snapValue(base.y + dy, grid) - (base.y + dy);
          }
          if (doc.settings.objectSnap) {
            const others = page.objects.filter((o) => !inter.ids.includes(o.id));
            const snapped = snapPointToObjects({ x: base.x + dx, y: base.y + dy }, others, inter.ids, 6 / this.cam.scale);
            dx += snapped.x - (base.x + dx);
            dy += snapped.y - (base.y + dy);
          }
        }
        const idSet = new Set(inter.ids);
        const originals = new Map(inter.originals.map((o) => [o.id, o]));
        const objects = page.objects.map((o) => {
          if (!idSet.has(o.id)) return o;
          const src = originals.get(o.id);
          return src ? translateObject(src, dx, dy) : o;
        });
        if (dx !== 0 || dy !== 0) inter.moved = true;
        store.replaceActiveObjects(objects);
        this.invalidate();
        break;
      }
      case 'resize': {
        const b = inter.bounds;
        const [hx, hy] = inter.handle === 'rotate' ? [0, -1] : HANDLE_SIGNS[inter.handle];
        let sx = 1;
        let sy = 1;
        if (hx !== 0) {
          const newW = hx === 1 ? world.x - b.x : b.x + b.w - world.x;
          sx = Math.max(0.02, Math.min(200, newW / Math.max(0.001, b.w)));
        }
        if (hy !== 0) {
          const newH = hy === 1 ? world.y - b.y : b.y + b.h - world.y;
          sy = Math.max(0.02, Math.min(200, newH / Math.max(0.001, b.h)));
        }
        if (e.shiftKey && hx !== 0 && hy !== 0) {
          const u = Math.max(sx, sy);
          sx = u;
          sy = u;
        }
        const ox = hx === -1 ? b.x + b.w : b.x;
        const oy = hy === -1 ? b.y + b.h : b.y;
        const store = useDocumentStore.getState();
        const page = selectActivePage(store);
        if (!page) break;
        const idSet = new Set(inter.ids);
        const originals = new Map(inter.originals.map((o) => [o.id, o]));
        const objects = page.objects.map((o) => {
          if (!idSet.has(o.id)) return o;
          const src = originals.get(o.id);
          return src ? scaleObject(src, sx, sy, ox, oy) : o;
        });
        inter.moved = true;
        store.replaceActiveObjects(objects);
        this.invalidate();
        break;
      }
      case 'rotate': {
        let deg = ((Math.atan2(world.y - inter.center.y, world.x - inter.center.x) - inter.startAngle) * 180) / Math.PI;
        if (e.shiftKey) deg = Math.round(deg / 15) * 15;
        const store = useDocumentStore.getState();
        const page = selectActivePage(store);
        if (!page) break;
        const idSet = new Set(inter.ids);
        const originals = new Map(inter.originals.map((o) => [o.id, o]));
        const objects = page.objects.map((o) => {
          if (!idSet.has(o.id)) return o;
          const src = originals.get(o.id);
          return src ? rotateObjectAround(src, deg, inter.center.x, inter.center.y) : o;
        });
        inter.moved = Math.abs(deg) > 0.05;
        store.replaceActiveObjects(objects);
        this.invalidate();
        break;
      }
      case 'marquee': {
        inter.current = world;
        this.invalidate();
        break;
      }
      case 'lasso': {
        const last = inter.points[inter.points.length - 1];
        if (Math.hypot(world.x - last.x, world.y - last.y) >= 2.5 / this.cam.scale) {
          inter.points.push(world);
          this.invalidate();
        }
        break;
      }
      case 'erase': {
        this.eraseBetween(inter, inter.lastWorld, world);
        inter.lastWorld = world;
        this.invalidate();
        break;
      }
      case 'laser': {
        this.addLaserPoint(world);
        break;
      }
    }
  };

  // ------------------------------------------------------------------ pointer up / cancel

  private onPointerUp = (e: PointerEvent): void => {
    if (this.mode === 'present') {
      this.presentUp(e);
      return;
    }
    const inter = this.interaction;
    this.pointer.down = false;
    if (!inter) {
      this.release(e);
      return;
    }
    const world = this.worldOfEvent(e);
    this.updatePointer(e);
    this.interaction = null;
    this.release(e);

    switch (inter.kind) {
      case 'pan':
        break;
      case 'draw':
        this.finishStroke(inter, world);
        break;
      case 'shape':
        this.finishShape(inter);
        break;
      case 'line':
        this.finishLine(inter);
        break;
      case 'move':
        if (inter.moved) useDocumentStore.getState().commitObjects(inter.before, 'Move');
        break;
      case 'resize':
        if (inter.moved) useDocumentStore.getState().commitObjects(inter.before, 'Resize');
        break;
      case 'rotate':
        if (inter.moved) useDocumentStore.getState().commitObjects(inter.before, 'Rotate');
        break;
      case 'marquee':
        this.finishMarquee(inter);
        break;
      case 'lasso':
        this.finishLasso(inter);
        break;
      case 'erase': {
        const store = useDocumentStore.getState();
        if (inter.changed) {
          store.commitObjects(inter.before, 'Erase');
          const now = useDocumentStore.getState();
          const page = selectActivePage(now);
          const alive = new Set(page?.objects.map((o) => o.id) ?? []);
          now.setSelection(now.selection.filter((id) => alive.has(id)));
        }
        break;
      }
      case 'laser':
        break;
    }
    this.updateHover(e, world, useToolStore.getState().tool);
    this.invalidate();
  };

  private onPointerCancel = (e: PointerEvent): void => {
    if (this.mode === 'present') {
      this.presentCancel();
      return;
    }
    this.pointer.down = false;
    this.release(e);
    if (this.interaction) this.cancelInteraction();
    this.invalidate();
  };

  private cancelInteraction(): void {
    const inter = this.interaction;
    this.interaction = null;
    if (!inter) return;
    if (inter.kind === 'move' || inter.kind === 'resize' || inter.kind === 'rotate' || inter.kind === 'erase') {
      const store = useDocumentStore.getState();
      const page = inter.before.pages.find((p) => p.id === inter.before.activePageId);
      if (page) {
        store.replaceActiveObjects(page.objects);
        store.setSelection(inter.before.selection);
      }
    }
  }

  // ------------------------------------------------------------------ finishing actions

  private finishStroke(inter: Extract<Interaction, { kind: 'draw' }>, world: Pt): void {
    const store = useDocumentStore.getState();
    const page = selectActivePage(store);
    if (!store.doc || !page) return;
    let pts = inter.points;
    const s = this.toScreen(world.x, world.y);
    const last = pts[pts.length - 1];
    const lastS = this.toScreen(last.x, last.y);
    if (pts.length > 1 && Math.hypot(s.x - lastS.x, s.y - lastS.y) > 1.5) {
      pts = [...pts, stabilizePoint(last, this.makeStrokePointFromInter(inter, world), inter.style.stabilization)];
    }
    const smoothed = pts.length > 2 ? smoothPoints(pts, inter.style.smoothing) : pts;
    const layerId = this.activeLayerId();
    const ts = useToolStore.getState();

    if (inter.mode === 'recognize') {
      const rec = recognizeShape(smoothed);
      if (rec && rec.kind === 'shape') {
        const obj = createShapeObject({ shape: rec.shape, x: rec.x, y: rec.y, width: rec.width, height: rec.height, style: shapeStyleFor(ts.shapeStyle), layerId });
        useDocumentStore.getState().addObjects([obj], 'Recognize shape', true);
        return;
      }
      if (rec && rec.kind === 'line') {
        const conn = createConnectorObject({
          start: { x: rec.x1, y: rec.y1 },
          end: { x: rec.x2, y: rec.y2 },
          routing: 'straight',
          arrowStart: false,
          arrowEnd: false,
          style: { color: ts.shapeStyle.stroke ?? '#111827', width: ts.shapeStyle.strokeWidth, opacity: ts.shapeStyle.opacity, dash: ts.shapeStyle.dash },
          layerId,
        });
        useDocumentStore.getState().addObjects([syncConnectorBounds(conn)], 'Recognize shape', true);
        return;
      }
      const fallback: StrokeStyle = { ...defaultPenStyle('ballpoint'), color: ts.shapeStyle.stroke ?? ts.penStyle.color, width: ts.penStyle.width, smoothing: 0.4 };
      useDocumentStore.getState().addObjects([createStrokeObject(smoothed, fallback, layerId)], 'Draw', true);
      return;
    }

    const obj = createStrokeObject(smoothed, { ...inter.style }, layerId);
    const label = TOOL_DEFS[inter.style.tool]?.label ?? 'Draw';
    useDocumentStore.getState().addObjects([obj], label, true);
  }

  private makeStrokePointFromInter(inter: Extract<Interaction, { kind: 'draw' }>, world: Pt): StrokePoint {
    const last = inter.points[inter.points.length - 1];
    return { x: world.x, y: world.y, p: last?.p ?? 0.5, t: Date.now() };
  }

  private finishShape(inter: Extract<Interaction, { kind: 'shape' }>): void {
    const r = normalizeRect(inter.start.x, inter.start.y, inter.current.x, inter.current.y);
    if (r.w < 3 || r.h < 3) return;
    const shape = shapeFromTool(inter.tool) ?? 'rectangle';
    const ts = useToolStore.getState();
    const obj = createShapeObject({ shape, x: r.x, y: r.y, width: r.w, height: r.h, style: shapeStyleFor(ts.shapeStyle), layerId: this.activeLayerId() });
    useDocumentStore.getState().addObjects([obj], 'Add shape', true);
  }

  private finishLine(inter: Extract<Interaction, { kind: 'line' }>): void {
    const start = inter.start;
    const end = inter.current;
    if (Math.hypot(end.x - start.x, end.y - start.y) < 4 / this.cam.scale) return;
    const ts = useToolStore.getState();
    const conn = createConnectorObject({
      start: inter.startSnap ? { x: inter.startSnap.x, y: inter.startSnap.y, objectId: inter.startSnap.objectId, anchor: inter.startSnap.anchor } : { x: start.x, y: start.y },
      end: inter.endSnap ? { x: inter.endSnap.x, y: inter.endSnap.y, objectId: inter.endSnap.objectId, anchor: inter.endSnap.anchor } : { x: end.x, y: end.y },
      routing: inter.routing,
      arrowStart: inter.arrowStart,
      arrowEnd: inter.arrowEnd,
      style: { ...ts.connectorStyle },
      layerId: this.activeLayerId(),
    });
    const label = inter.arrowStart && inter.arrowEnd ? 'Add double arrow' : inter.arrowEnd ? 'Add arrow' : inter.routing === 'straight' && !inter.arrowStart ? 'Add line' : 'Add connector';
    useDocumentStore.getState().addObjects([syncConnectorBounds(conn)], label, true);
  }

  private finishMarquee(inter: Extract<Interaction, { kind: 'marquee' }>): void {
    const store = useDocumentStore.getState();
    const page = selectActivePage(store);
    if (!store.doc || !page) return;
    const rect = normalizeRect(inter.start.x, inter.start.y, inter.current.x, inter.current.y);
    if (rect.w < 2 && rect.h < 2) return;
    const hidden = hiddenLayersOf(store.doc);
    const hits = page.objects.filter((o) => !hidden.has(o.layerId) && !o.locked && objectIntersectsRect(o, rect)).map((o) => o.id);
    const ids = [...new Set([...inter.baseSelection, ...hits])];
    store.setSelection(store.expandSelectionWithGroups(ids));
  }

  private finishLasso(inter: Extract<Interaction, { kind: 'lasso' }>): void {
    const store = useDocumentStore.getState();
    const page = selectActivePage(store);
    if (!store.doc || !page || inter.points.length < 3) return;
    const hidden = hiddenLayersOf(store.doc);
    const hits = page.objects.filter((o) => !hidden.has(o.layerId) && !o.locked && objectIntersectsPolygon(o, inter.points)).map((o) => o.id);
    const ids = [...new Set([...inter.baseSelection, ...hits])];
    store.setSelection(store.expandSelectionWithGroups(ids));
  }

  // ------------------------------------------------------------------ erasing

  private eraseAt(world: Pt, radius: number): void {
    const inter = this.interaction;
    if (!inter || inter.kind !== 'erase') return;
    const store = useDocumentStore.getState();
    const doc = store.doc;
    const page = selectActivePage(store);
    if (!doc || !page) return;
    const hidden = hiddenLayersOf(doc);
    let objects = page.objects;
    if (inter.tool === 'pixel-eraser') {
      const next = erasePixelsFromObjects(objects, world.x, world.y, radius, inter.layerId, hidden);
      if (next.length !== objects.length || next.some((o, i) => o.id !== objects[i].id)) {
        inter.changed = true;
        store.replaceActiveObjects(next);
      }
    } else if (inter.tool === 'stroke-eraser') {
      const keep = objects.filter((o) => !(o.type === 'stroke' && !o.locked && !hidden.has(o.layerId) && strokeTouchesCircle(o, world.x, world.y, radius)));
      if (keep.length !== objects.length) {
        inter.changed = true;
        store.replaceActiveObjects(keep);
      }
    } else {
      const candidates = objects.filter((o) => !hidden.has(o.layerId) && !o.locked);
      for (let i = candidates.length - 1; i >= 0; i -= 1) {
        if (hitTestObject(candidates[i], world, Math.max(2 / this.cam.scale, radius * 0.35))) {
          const target = candidates[i];
          store.replaceActiveObjects(objects.filter((o) => o.id !== target.id));
          inter.changed = true;
          break;
        }
      }
    }
  }

  private eraseBetween(inter: Extract<Interaction, { kind: 'erase' }>, a: Pt, b: Pt): void {
    const dist = Math.hypot(b.x - a.x, b.y - a.y);
    const step = Math.max(1 / this.cam.scale, inter.radius * 0.45);
    const n = Math.max(1, Math.ceil(dist / step));
    for (let i = 1; i <= n; i += 1) {
      const t = i / n;
      this.eraseAt({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }, inter.radius);
    }
  }

  // ------------------------------------------------------------------ freeform draft

  private finishFreeform(): void {
    const draft = this.freeform;
    this.freeform = null;
    if (!draft || draft.points.length < 3) return;
    const b = boundsFromPoints(draft.points);
    if (!b || b.w < 2 || b.h < 2) return;
    const local = draft.points.map((p) => ({ x: p.x - b.x, y: p.y - b.y }));
    const ts = useToolStore.getState();
    const obj = createShapeObject({ shape: 'freeform', x: b.x, y: b.y, width: b.w, height: b.h, points: local, style: shapeStyleFor(ts.shapeStyle), layerId: draft.layerId });
    useDocumentStore.getState().addObjects([obj], 'Add freeform shape', true);
    useToolStore.getState().setTool('select');
  }

  private cancelFreeform(): void {
    this.freeform = null;
  }

  // ------------------------------------------------------------------ double click

  private onDblClick = (e: MouseEvent): void => {
    if (this.mode === 'present') return;
    const store = useDocumentStore.getState();
    const doc = store.doc;
    const page = selectActivePage(store);
    if (!doc || !page) return;
    if (store.editingTextId) return;
    const world = this.worldOfEvent(e);
    const tool = useToolStore.getState().tool;
    if (tool === 'freeform') {
      this.finishFreeform();
      return;
    }
    if (tool === 'laser' || tool === 'spotlight' || tool === 'hand' || isWritingTool(tool) || isLineTool(tool) || isShapeToolId(tool)) return;
    const hidden = hiddenLayersOf(doc);
    const hit = hitTestObjects(page.objects.filter((o) => !hidden.has(o.layerId)), world, 6 / this.cam.scale, true);
    if (hit) {
      if (hit.locked) return;
      if (hit.type === 'text' || hit.type === 'sticky' || hit.type === 'shape') {
        useDocumentStore.getState().beginTextEdit(hit.id);
        return;
      }
      return;
    }
    if (tool === 'select' || tool === 'text') this.createTextAt(world);
  };

  // ------------------------------------------------------------------ hover / cursor

  private updateHover(e: PointerEvent | MouseEvent, world: Pt, tool: ToolId): void {
    if (this.interaction) return;
    if (isLineTool(tool)) {
      const store = useDocumentStore.getState();
      const doc = store.doc;
      const page = selectActivePage(store);
      if (doc && page) {
        const hidden = hiddenLayersOf(doc);
        const radius = 36 / this.cam.scale;
        const near = page.objects.filter((o) => {
          if (hidden.has(o.layerId) || o.locked) return false;
          if (o.type !== 'shape' && o.type !== 'text' && o.type !== 'sticky' && o.type !== 'image' && o.type !== 'table') return false;
          const b = inflateBounds(objectAABB(o), radius);
          return world.x >= b.x && world.y >= b.y && world.x <= b.x + b.w && world.y <= b.y + b.h;
        });
        this.anchorHover = near.flatMap((o) => getAnchorPoints(o));
      } else {
        this.anchorHover = [];
      }
      this.invalidate();
      return;
    }
    if (this.anchorHover.length > 0) this.anchorHover = [];

    if (tool === 'select') {
      let cursor = 'default';
      const store = useDocumentStore.getState();
      const doc = store.doc;
      const page = selectActivePage(store);
      if (doc && page) {
        const lockedLayers = lockedLayersOf(doc);
        const selObjs = page.objects.filter((o) => store.selection.includes(o.id));
        const bounds = boundsOfObjects(selObjs);
        if (bounds && selObjs.some((o) => isTransformable(o, lockedLayers))) {
          const s = this.screenOfEvent(e);
          const handle = this.handleAt(s.x, s.y, bounds);
          if (handle) cursor = HANDLE_CURSORS[handle];
        }
        if (cursor === 'default') {
          const hidden = hiddenLayersOf(doc);
          const hit = hitTestObjects(page.objects.filter((o) => !hidden.has(o.layerId)), world, 6 / this.cam.scale, true);
          if (hit && store.selection.includes(hit.id)) cursor = 'move';
        }
      }
      if (cursor !== this.hoverCursor) {
        this.hoverCursor = cursor;
        this.refreshCursor();
      }
    } else if (this.hoverCursor) {
      this.hoverCursor = '';
      this.refreshCursor();
    }
  }

  private refreshCursor(): void {
    let c = 'default';
    if (this.mode === 'present') {
      const p = useWorkspaceStore.getState().presenter.tool;
      c = p === 'pen' ? 'crosshair' : p === 'none' ? 'default' : 'none';
      this.canvas.style.cursor = c;
      return;
    }
    const tool = useToolStore.getState().tool;
    switch (tool) {
      case 'select':
        c = this.hoverCursor || 'default';
        break;
      case 'hand':
        c = this.pointer.down ? 'grabbing' : 'grab';
        break;
      case 'text':
        c = 'text';
        break;
      case 'pixel-eraser':
      case 'stroke-eraser':
      case 'object-eraser':
      case 'spotlight':
        c = 'none';
        break;
      case 'image':
        c = 'copy';
        break;
      default:
        c = 'crosshair';
    }
    if (this.spaceDown) c = this.pointer.down ? 'grabbing' : 'grab';
    this.canvas.style.cursor = c;
  }

  private handleAt(sx: number, sy: number, bounds: Rect): HandleId | null {
    const zoom = this.cam.scale;
    const toS = (wx: number, wy: number): Pt => ({ x: (wx - this.cam.x) * zoom, y: (wy - this.cam.y) * zoom });
    const top = toS(bounds.x + bounds.w / 2, bounds.y);
    if (Math.hypot(top.x - sx, top.y - 26 - sy) <= 12) return 'rotate';
    for (const key of Object.keys(HANDLE_SIGNS) as (keyof typeof HANDLE_SIGNS)[]) {
      const [hx, hy] = HANDLE_SIGNS[key];
      const p = toS(bounds.x + ((hx + 1) / 2) * bounds.w, bounds.y + ((hy + 1) / 2) * bounds.h);
      if (Math.hypot(p.x - sx, p.y - sy) <= 12) return key;
    }
    return null;
  }

  // ------------------------------------------------------------------ laser

  private addLaserPoint(world: Pt): void {
    const now = performance.now();
    const last = this.laserTrail[this.laserTrail.length - 1];
    if (last && Math.hypot(world.x - last.x, world.y - last.y) < 1.2 / this.cam.scale) return;
    this.laserTrail.push({ x: world.x, y: world.y, t: now });
    if (this.laserTrail.length > 400) this.laserTrail.splice(0, this.laserTrail.length - 400);
    this.invalidate();
  }

  // ------------------------------------------------------------------ presenter pointer handling

  private presentDown(e: PointerEvent): void {
    if (e.button === 2) return;
    const s = this.updatePointer(e);
    const world = this.toWorld(s.x, s.y);
    const p = useWorkspaceStore.getState().presenter;
    this.pointer.down = true;
    this.presentStart = s;
    const tool = this.effectiveTool();
    if (tool === 'ballpoint' && !this.interaction) {
      const pt = this.makeStrokePoint(e, world.x, world.y);
      this.interaction = { kind: 'draw', pointerId: e.pointerId, mode: 'ink', points: [pt], style: this.presentationPenStyle(), pointerType: e.pointerType };
      this.capture(e);
      this.invalidate();
    } else if (p.tool === 'laser') {
      this.addLaserPoint(world);
    }
  }

  private presentMove(e: PointerEvent): void {
    const s = this.updatePointer(e);
    const world = this.toWorld(s.x, s.y);
    const tool = this.effectiveTool();
    const inter = this.interaction;
    if (tool === 'ballpoint' && inter && inter.kind === 'draw') {
      const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
      const list = events.length > 0 ? events : [e];
      for (const ce of list) {
        const w = this.worldOfEvent(ce);
        const pt = this.makeStrokePoint(ce, w.x, w.y);
        const last = inter.points[inter.points.length - 1];
        const next = stabilizePoint(last, pt, inter.style.stabilization);
        if (Math.hypot(next.x - last.x, next.y - last.y) >= 0.6) inter.points.push(next);
      }
      this.invalidate();
      return;
    }
    if (tool === 'laser') {
      this.addLaserPoint(world);
    } else if (tool === 'spotlight') {
      this.invalidate();
    }
    void s;
  }

  private presentUp(e: PointerEvent): void {
    const s = this.updatePointer(e);
    this.pointer.down = false;
    const inter = this.interaction;
    this.interaction = null;
    this.release(e);
    const start = this.presentStart;
    this.presentStart = null;
    if (inter && inter.kind === 'draw') {
      if (inter.points.length >= 1) {
        const pts = inter.points.length > 2 ? smoothPoints(inter.points, inter.style.smoothing) : inter.points;
        const obj = createStrokeObject(pts, { ...inter.style }, this.activeLayerId());
        const store = useDocumentStore.getState();
        if (selectActivePage(store)) store.addObjects([obj], 'Annotate', false);
      }
      this.invalidate();
      return;
    }
    if (start && Math.hypot(s.x - start.x, s.y - start.y) < 6 && useWorkspaceStore.getState().presenter.tool === 'none') {
      this.callbacks.onPresenterTap?.(s.x / Math.max(1, this.w));
    }
  }

  private presentCancel(): void {
    this.pointer.down = false;
    this.interaction = null;
    this.presentStart = null;
    this.invalidate();
  }

  // ------------------------------------------------------------------ render loop

  private loop = (): void => {
    if (this.destroyed) return;
    this.raf = requestAnimationFrame(this.loop);
    const now = performance.now();
    if (this.laserTrail.length > 0) {
      const before = this.laserTrail.length;
      this.laserTrail = this.laserTrail.filter((p) => now - p.t < 1000);
      if (this.laserTrail.length !== before || this.laserTrail.length > 0) this.dirty = true;
    }
    if (!this.dirty) return;
    this.dirty = false;
    this.render(now);
  };

  private render(now: number): void {
    const ctx = this.ctx;
    const w = this.w;
    const h = this.h;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const state = useDocumentStore.getState();
    const doc = state.doc;
    const page = selectActivePage(state);
    if (!doc || !page) return;

    const zoom = this.cam.scale;
    ctx.save();
    ctx.translate(-this.cam.x * zoom, -this.cam.y * zoom);
    ctx.scale(zoom, zoom);
    const viewRect: Rect = { x: this.cam.x, y: this.cam.y, w: w / zoom, h: h / zoom };

    if (!doc.infinite) {
      ctx.save();
      ctx.shadowColor = 'rgba(15, 23, 42, 0.18)';
      ctx.shadowBlur = 26 / zoom;
      ctx.shadowOffsetY = 8 / zoom;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, doc.width, doc.height);
      ctx.restore();
    }

    drawPageContent(ctx, page, doc, { infinite: doc.infinite, viewRect, editingId: this.mode === 'edit' ? state.editingTextId : null, cull: true, pageBorder: this.mode === 'edit' }, this.pdfBitmaps.get(page.id) ?? null);

    if (this.mode === 'edit') this.renderWorldOverlays(ctx, doc, page);
    ctx.restore();

    const s = { now, w, h };
    if (this.mode === 'edit') this.renderScreenOverlays(ctx, s.now, doc, page);
    else this.renderPresenterOverlays(ctx, s.now);

    // Publish the camera to React (throttled state updates; setView ignores equal values).
    useWorkspaceStore.getState().setView({ x: this.cam.x, y: this.cam.y, scale: this.cam.scale });
  }

  private renderWorldOverlays(ctx: CanvasRenderingContext2D, doc: SketrixDocument, page: SketrixPage): void {
    const zoom = this.cam.scale;
    const inter = this.interaction;
    const ts = useToolStore.getState();

    // Freeform draft.
    if (this.freeform && this.freeform.points.length > 0) {
      const pts = this.freeform.points;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i].x, pts[i].y);
      if (this.pointer.inside) ctx.lineTo(this.toWorld(this.pointer.x, this.pointer.y).x, this.toWorld(this.pointer.x, this.pointer.y).y);
      ctx.strokeStyle = '#2563EB';
      ctx.lineWidth = 1.5 / zoom;
      ctx.setLineDash([5 / zoom, 4 / zoom]);
      ctx.stroke();
      ctx.setLineDash([]);
      for (const p of pts) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, 4 / zoom, 0, Math.PI * 2);
        ctx.fillStyle = '#FFFFFF';
        ctx.fill();
        ctx.strokeStyle = '#2563EB';
        ctx.lineWidth = 1.5 / zoom;
        ctx.stroke();
      }
      if (pts.length >= 3) {
        ctx.beginPath();
        ctx.arc(pts[0].x, pts[0].y, 7 / zoom, 0, Math.PI * 2);
        ctx.strokeStyle = '#2563EB';
        ctx.lineWidth = 1.5 / zoom;
        ctx.stroke();
      }
      ctx.restore();
    }

    // Anchor hints while a connector tool is active.
    if (this.anchorHover.length > 0 && !inter) {
      ctx.save();
      for (const a of this.anchorHover) {
        ctx.beginPath();
        ctx.arc(a.x, a.y, 4 / zoom, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(37, 99, 235, 0.9)';
        ctx.fill();
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 1.2 / zoom;
        ctx.stroke();
      }
      ctx.restore();
    }

    if (!inter) return;

    if (inter.kind === 'draw' && inter.points.length > 0) {
      const preview: StrokeObject = {
        id: 'preview',
        type: 'stroke',
        layerId: '',
        x: 0,
        y: 0,
        width: 0,
        height: 0,
        rotation: 0,
        opacity: 1,
        locked: false,
        points: inter.points,
        style: inter.style,
      };
      drawObject(ctx, preview, doc, null);
    } else if (inter.kind === 'shape') {
      const r = normalizeRect(inter.start.x, inter.start.y, inter.current.x, inter.current.y);
      if (r.w > 0.5 && r.h > 0.5) {
        const style = shapeStyleFor(ts.shapeStyle);
        const shape: ShapeKind = shapeFromTool(inter.tool) ?? 'rectangle';
        ctx.save();
        ctx.translate(r.x, r.y);
        ctx.beginPath();
        traceShapePath(ctx, shape, r.w, r.h);
        if (style.fill) {
          ctx.globalAlpha = Math.max(0, Math.min(1, style.fillOpacity * 0.85));
          ctx.fillStyle = style.fill;
          ctx.fill();
        }
        if (style.stroke) {
          ctx.globalAlpha = Math.max(0, Math.min(1, style.opacity));
          ctx.strokeStyle = style.stroke;
          ctx.lineWidth = style.strokeWidth;
          ctx.lineJoin = 'round';
          if (style.dash === 'dashed') ctx.setLineDash([style.strokeWidth * 3 + 2, style.strokeWidth * 2 + 2]);
          else if (style.dash === 'dotted') ctx.setLineDash([style.strokeWidth * 0.8, style.strokeWidth * 1.8 + 1]);
          ctx.stroke();
        }
        ctx.restore();
      }
    } else if (inter.kind === 'line') {
      const cs = ts.connectorStyle;
      ctx.save();
      ctx.strokeStyle = cs.color;
      ctx.lineWidth = cs.width;
      ctx.lineCap = 'round';
      ctx.setLineDash(inter.shift ? [6 / zoom, 4 / zoom] : []);
      ctx.globalAlpha = Math.max(0.3, cs.opacity);
      ctx.beginPath();
      ctx.moveTo(inter.start.x, inter.start.y);
      ctx.lineTo(inter.current.x, inter.current.y);
      ctx.stroke();
      ctx.setLineDash([]);
      const dx = inter.current.x - inter.start.x;
      const dy = inter.current.y - inter.start.y;
      const len = Math.hypot(dx, dy);
      if (len > 1) {
        const ux = dx / len;
        const uy = dy / len;
        const size = Math.max(10, cs.width * 4);
        const head = (tip: Pt, sign: number) => {
          const bx = tip.x - ux * size * sign;
          const by = tip.y - uy * size * sign;
          ctx.beginPath();
          ctx.moveTo(tip.x, tip.y);
          ctx.lineTo(bx - uy * size * 0.42, by + ux * size * 0.42);
          ctx.lineTo(bx + uy * size * 0.42, by - ux * size * 0.42);
          ctx.closePath();
          ctx.fillStyle = cs.color;
          ctx.fill();
        };
        if (inter.arrowEnd) head(inter.current, 1);
        if (inter.arrowStart) head(inter.start, -1);
      }
      if (inter.startSnap) {
        ctx.beginPath();
        ctx.arc(inter.start.x, inter.start.y, 5 / zoom, 0, Math.PI * 2);
        ctx.strokeStyle = '#2563EB';
        ctx.lineWidth = 1.5 / zoom;
        ctx.stroke();
      }
      if (inter.endSnap) {
        ctx.beginPath();
        ctx.arc(inter.current.x, inter.current.y, 5 / zoom, 0, Math.PI * 2);
        ctx.strokeStyle = '#2563EB';
        ctx.lineWidth = 1.5 / zoom;
        ctx.stroke();
      }
      ctx.restore();
    } else if (inter.kind === 'marquee') {
      const r = normalizeRect(inter.start.x, inter.start.y, inter.current.x, inter.current.y);
      ctx.save();
      ctx.fillStyle = 'rgba(37, 99, 235, 0.08)';
      ctx.strokeStyle = 'rgba(37, 99, 235, 0.85)';
      ctx.lineWidth = 1 / zoom;
      ctx.setLineDash([5 / zoom, 4 / zoom]);
      ctx.fillRect(r.x, r.y, r.w, r.h);
      ctx.strokeRect(r.x, r.y, r.w, r.h);
      ctx.restore();
    } else if (inter.kind === 'lasso' && inter.points.length > 1) {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(inter.points[0].x, inter.points[0].y);
      for (let i = 1; i < inter.points.length; i += 1) ctx.lineTo(inter.points[i].x, inter.points[i].y);
      ctx.closePath();
      ctx.fillStyle = 'rgba(37, 99, 235, 0.08)';
      ctx.strokeStyle = 'rgba(37, 99, 235, 0.85)';
      ctx.lineWidth = 1.2 / zoom;
      ctx.setLineDash([5 / zoom, 4 / zoom]);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
    void page;
  }

  private renderScreenOverlays(ctx: CanvasRenderingContext2D, now: number, doc: SketrixDocument, page: SketrixPage): void {
    const state = useDocumentStore.getState();
    const zoom = this.cam.scale;
    const ts = useToolStore.getState();
    const inter = this.interaction;

    // Selection frame + handles.
    if (!state.editingTextId && state.selection.length > 0 && !(inter && (inter.kind === 'marquee' || inter.kind === 'lasso'))) {
      const selSet = new Set(state.selection);
      const selObjs = page.objects.filter((o) => selSet.has(o.id));
      const bounds = boundsOfObjects(selObjs);
      if (bounds && selObjs.length > 0) {
        const lockedLayers = lockedLayersOf(doc);
        const transformable = selObjs.some((o) => isTransformable(o, lockedLayers));
        const sx = (bounds.x - this.cam.x) * zoom;
        const sy = (bounds.y - this.cam.y) * zoom;
        const sw = bounds.w * zoom;
        const sh = bounds.h * zoom;
        ctx.save();
        ctx.strokeStyle = transformable ? '#2563EB' : 'rgba(100,116,139,0.9)';
        ctx.lineWidth = 1.25;
        if (!transformable) ctx.setLineDash([5, 4]);
        ctx.strokeRect(sx, sy, sw, sh);
        ctx.setLineDash([]);
        if (transformable) {
          const topX = sx + sw / 2;
          ctx.beginPath();
          ctx.moveTo(topX, sy);
          ctx.lineTo(topX, sy - 26);
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(topX, sy - 26, 5, 0, Math.PI * 2);
          ctx.fillStyle = '#FFFFFF';
          ctx.fill();
          ctx.stroke();
          for (const key of Object.keys(HANDLE_SIGNS) as (keyof typeof HANDLE_SIGNS)[]) {
            const [hx, hy] = HANDLE_SIGNS[key];
            const px = sx + ((hx + 1) / 2) * sw;
            const py = sy + ((hy + 1) / 2) * sh;
            ctx.beginPath();
            ctx.rect(px - 4.5, py - 4.5, 9, 9);
            ctx.fillStyle = '#FFFFFF';
            ctx.fill();
            ctx.strokeStyle = '#2563EB';
            ctx.lineWidth = 1.5;
            ctx.stroke();
          }
        }
        ctx.restore();
      }
    }

    // Eraser cursor.
    if ((ts.tool === 'pixel-eraser' || ts.tool === 'stroke-eraser' || ts.tool === 'object-eraser') && this.pointer.inside && !inter) {
      const r = ts.eraserSize / 2;
      ctx.save();
      if (ts.tool === 'pixel-eraser') {
        ctx.beginPath();
        ctx.arc(this.pointer.x, this.pointer.y, r, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255,255,255,0.55)';
        ctx.fill();
      }
      ctx.beginPath();
      ctx.arc(this.pointer.x, this.pointer.y, r, 0, Math.PI * 2);
      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(this.pointer.x, this.pointer.y, Math.max(1.5, r * 0.12), 0, Math.PI * 2);
      ctx.fillStyle = '#334155';
      ctx.fill();
      ctx.restore();
    }

    // Laser trail.
    if (this.laserTrail.length > 0) {
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (let i = 1; i < this.laserTrail.length; i += 1) {
        const a = this.laserTrail[i - 1];
        const b = this.laserTrail[i];
        const age = now - b.t;
        if (age > 1000) continue;
        const alpha = Math.max(0, 1 - age / 1000);
        const sa = this.toScreen(a.x, a.y);
        const sb = this.toScreen(b.x, b.y);
        ctx.strokeStyle = hexToRgba(ts.laserColor, alpha * 0.85);
        ctx.lineWidth = 7 * alpha;
        ctx.beginPath();
        ctx.moveTo(sa.x, sa.y);
        ctx.lineTo(sb.x, sb.y);
        ctx.stroke();
        ctx.fillStyle = hexToRgba(ts.laserColor, alpha * 0.3);
        ctx.beginPath();
        ctx.arc(sb.x, sb.y, 10 * alpha, 0, Math.PI * 2);
        ctx.fill();
      }
      const last = this.laserTrail[this.laserTrail.length - 1];
      if (now - last.t < 1000) {
        const sp = this.toScreen(last.x, last.y);
        ctx.fillStyle = hexToRgba(ts.laserColor, 0.95);
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, 4.5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // Spotlight (edit mode).
    if (ts.tool === 'spotlight' && this.pointer.inside) {
      this.drawSpotlight(ctx, ts.spotlightRadius);
    }
  }

  private renderPresenterOverlays(ctx: CanvasRenderingContext2D, now: number): void {
    const p = useWorkspaceStore.getState().presenter;
    const ts = useToolStore.getState();
    if (this.laserTrail.length > 0) {
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (let i = 1; i < this.laserTrail.length; i += 1) {
        const a = this.laserTrail[i - 1];
        const b = this.laserTrail[i];
        const age = now - b.t;
        if (age > 1000) continue;
        const alpha = Math.max(0, 1 - age / 1000);
        const sa = this.toScreen(a.x, a.y);
        const sb = this.toScreen(b.x, b.y);
        ctx.strokeStyle = hexToRgba('#EF4444', alpha * 0.9);
        ctx.lineWidth = 8 * alpha;
        ctx.beginPath();
        ctx.moveTo(sa.x, sa.y);
        ctx.lineTo(sb.x, sb.y);
        ctx.stroke();
      }
      const last = this.laserTrail[this.laserTrail.length - 1];
      if (now - last.t < 1000) {
        const sp = this.toScreen(last.x, last.y);
        ctx.fillStyle = hexToRgba('#EF4444', 0.95);
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, 5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
    if (p.tool === 'spotlight' && this.pointer.inside) {
      this.drawSpotlight(ctx, 170);
    }
    void ts;
  }

  private drawSpotlight(ctx: CanvasRenderingContext2D, radius: number): void {
    const x = this.pointer.x;
    const y = this.pointer.y;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, this.w, this.h);
    ctx.arc(x, y, radius, 0, Math.PI * 2, true);
    ctx.fillStyle = 'rgba(8, 12, 24, 0.66)';
    ctx.fill('evenodd');
    const grad = ctx.createRadialGradient(x, y, radius * 0.82, x, y, radius * 1.12);
    grad.addColorStop(0, 'rgba(8, 12, 24, 0)');
    grad.addColorStop(1, 'rgba(8, 12, 24, 0.5)');
    ctx.beginPath();
    ctx.arc(x, y, radius * 1.12, 0, Math.PI * 2);
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
}

function isShapeToolId(tool: ToolId): boolean {
  return shapeFromTool(tool) !== null && tool !== 'freeform';
}

/** Hit-test helper used by the context menu and by unit tests. */
export function isObjectUnderPoint(obj: SketrixObject, world: Pt, tolerance: number): boolean {
  return hitTestObject(obj, world, tolerance);
}

export function objectCornersForExport(obj: SketrixObject): Pt[] {
  return objectCorners(obj);
}
