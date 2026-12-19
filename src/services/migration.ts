// Versioned document migration (mirrors the Rust core migration for browser mode and JSON imports).

import type { SketrixDocument, SketrixObject, SketrixPage, WorkspaceType } from '../types';

export const CURRENT_VERSION = 2;

type Json = Record<string, unknown>;

function isObject(v: unknown): v is Json {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function num(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function str(v: unknown, fallback: string): string {
  return typeof v === 'string' ? v : fallback;
}

function mapWorkspace(raw: unknown): WorkspaceType {
  switch (raw) {
    case 'whiteboard':
    case 'board':
    case 'canvas':
      return 'whiteboard';
    case 'notebook':
    case 'notes':
    case 'pages':
      return 'notebook';
    case 'presentation':
    case 'slides':
      return 'presentation';
    case 'pdf':
    case 'pdf-annotation':
    case 'annotation':
      return 'pdf';
    default:
      return 'whiteboard';
  }
}

export function defaultBackground() {
  return { color: '#FFFFFF', pattern: 'none' as const, gridSize: 24, gridColor: '#D4D4D8' };
}

function normalizePoints(raw: unknown): { x: number; y: number; p?: number; t?: number; tx?: number; ty?: number }[] {
  if (!Array.isArray(raw)) return [];
  const out: { x: number; y: number; p?: number; t?: number; tx?: number; ty?: number }[] = [];
  for (const item of raw) {
    if (Array.isArray(item) && item.length >= 2) {
      out.push({ x: num(item[0], 0), y: num(item[1], 0), ...(typeof item[2] === 'number' ? { p: item[2] } : {}) });
    } else if (isObject(item)) {
      out.push({
        x: num(item.x, 0),
        y: num(item.y, 0),
        ...(typeof item.p === 'number' ? { p: item.p } : {}),
        ...(typeof item.t === 'number' ? { t: item.t } : {}),
        ...(typeof item.tx === 'number' ? { tx: item.tx } : {}),
        ...(typeof item.ty === 'number' ? { ty: item.ty } : {}),
      });
    }
  }
  return out;
}

function boundsOfPoints(points: { x: number; y: number }[]) {
  if (points.length === 0) return { x: 0, y: 0, w: 0, h: 0 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

function migrateV0(raw: Json): Json {
  const workspace = mapWorkspace(raw.workspaceType ?? raw.workspace);
  const width = num(raw.pageWidth ?? raw.width, 1280);
  const height = num(raw.pageHeight ?? raw.height, 720);
  const rawPages: Json[] = Array.isArray(raw.pages)
    ? (raw.pages as Json[])
    : [{ id: 'page-1', elements: Array.isArray(raw.elements) ? raw.elements : [] }];
  const pages = rawPages.map((page, index) => {
    const pageId = str(page.id, `page-${index + 1}`);
    const elements = (Array.isArray(page.elements) ? page.elements : Array.isArray(page.objects) ? page.objects : []) as Json[];
    const objects = elements.map((el, elIndex) => {
      const id = str(el.id, `${pageId}-obj-${elIndex + 1}`);
      const kind = str(el.type, 'shape');
      if (kind === 'pen' || kind === 'stroke' || kind === 'ink') {
        const points = normalizePoints(el.points);
        const b = boundsOfPoints(points);
        return {
          id,
          type: 'stroke',
          layerId: 'layer-1',
          x: b.x,
          y: b.y,
          width: b.w,
          height: b.h,
          rotation: 0,
          opacity: 1,
          locked: false,
          points,
          style: {
            tool: 'ballpoint',
            color: str(el.color, '#111827'),
            width: num(el.thickness ?? el.width, 2),
            opacity: num(el.opacity, 1),
            smoothing: 0.5,
            stabilization: 0.2,
          },
        };
      }
      if (kind === 'text') {
        const text = str(el.text, '');
        return {
          id,
          type: 'text',
          layerId: 'layer-1',
          x: num(el.x, 0),
          y: num(el.y, 0),
          width: num(el.width, 240),
          height: num(el.height, 48),
          rotation: 0,
          opacity: 1,
          locked: false,
          content: {
            paragraphs: text.split('\n').map((line) => ({ runs: [{ text: line }], align: 'left', list: 'none', lineHeight: 1.35 })),
          },
          style: {
            fontFamily: 'Inter',
            fontSize: num(el.fontSize, 18),
            color: str(el.color, '#111827'),
            bold: false,
            italic: false,
            underline: false,
            align: 'left',
            lineHeight: 1.35,
            letterSpacing: 0,
            backgroundColor: null,
            padding: 4,
          },
        };
      }
      return { ...el, id, type: kind === 'rect' ? 'shape' : kind, layerId: 'layer-1' };
    });
    return {
      id: pageId,
      title: str(page.title, ''),
      background: isObject(page.background) ? page.background : defaultBackground(),
      objects,
      notes: str(page.notes, ''),
    };
  });
  return {
    format: 'sketrix',
    version: 1,
    id: str(raw.id, `doc-${Date.now()}`),
    title: str(raw.title, 'Untitled'),
    workspaceType: workspace,
    pageWidth: width,
    pageHeight: height,
    pages,
    createdAt: raw.createdAt ?? Date.now(),
    updatedAt: raw.updatedAt ?? Date.now(),
  };
}

function migrateV1(raw: Json): Json {
  const workspace = mapWorkspace(raw.workspaceType ?? raw.workspace);
  const pages = (Array.isArray(raw.pages) ? raw.pages : []).map((page) => {
    if (!isObject(page)) return page;
    const p = { ...page };
    if (!Array.isArray(p.objects)) {
      p.objects = Array.isArray(p.elements) ? p.elements : [];
      delete p.elements;
    }
    return p;
  });
  return {
    format: 'sketrix',
    version: 2,
    id: str(raw.id, `doc-${Date.now()}`),
    title: str(raw.title, 'Untitled'),
    workspace,
    width: num(raw.pageWidth ?? raw.width, 1280),
    height: num(raw.pageHeight ?? raw.height, 720),
    infinite: workspace === 'whiteboard',
    pages,
    layers: [{ id: 'layer-1', name: 'Layer 1', visible: true, locked: false, opacity: 1 }],
    assets: {},
    settings: { gridSnap: false, objectSnap: true, defaultFont: 'Inter', autosaveSeconds: 30 },
    meta: {
      createdAt: num(raw.createdAt, Date.now()),
      updatedAt: num(raw.updatedAt, Date.now()),
      appVersion: '0.1.0',
      createdWith: 'Sketrix',
    },
  };
}

function ensureObjectDefaults(obj: Json, layerId: string): Json {
  const kind = str(obj.type, '');
  const out: Json = { ...obj };
  out.layerId = typeof out.layerId === 'string' && out.layerId ? out.layerId : layerId;
  out.x = num(out.x, 0);
  out.y = num(out.y, 0);
  out.width = num(out.width, 0);
  out.height = num(out.height, 0);
  out.rotation = num(out.rotation, 0);
  out.opacity = num(out.opacity, 1);
  out.locked = typeof out.locked === 'boolean' ? out.locked : false;
  if (kind === 'stroke') {
    out.points = normalizePoints(out.points);
    const style = isObject(out.style) ? out.style : {};
    out.style = {
      tool: 'ballpoint',
      color: '#111827',
      width: 2,
      opacity: 1,
      smoothing: 0.5,
      stabilization: 0.2,
      pressureSize: true,
      pressureOpacity: false,
      taper: false,
      texture: 0,
      seed: 1,
      ...style,
    };
  } else if (kind === 'shape') {
    out.shape = str(out.shape, 'rectangle');
    const style = isObject(out.style) ? out.style : {};
    out.style = { fill: null, fillOpacity: 1, stroke: '#111827', strokeWidth: 2, opacity: 1, dash: 'solid', shadow: false, ...style };
  } else if (kind === 'text') {
    if (!isObject(out.content)) out.content = { paragraphs: [] };
    const style = isObject(out.style) ? out.style : {};
    out.style = {
      fontFamily: 'Inter',
      fontSize: 18,
      color: '#111827',
      bold: false,
      italic: false,
      underline: false,
      align: 'left',
      lineHeight: 1.35,
      letterSpacing: 0,
      backgroundColor: null,
      padding: 4,
      ...style,
    };
  } else if (kind === 'sticky') {
    out.text = str(out.text, '');
    const style = isObject(out.style) ? out.style : {};
    out.style = { fill: '#FEF3C7', textColor: '#1F2937', fontSize: 16, fontFamily: 'Inter', ...style };
  } else if (kind === 'image') {
    out.assetId = str(out.assetId, '');
    out.naturalWidth = num(out.naturalWidth, 100);
    out.naturalHeight = num(out.naturalHeight, 100);
  } else if (kind === 'connector') {
    out.start = isObject(out.start) ? out.start : { x: 0, y: 0 };
    out.end = isObject(out.end) ? out.end : { x: 0, y: 0 };
    out.routing = str(out.routing, 'straight');
    out.arrowStart = Boolean(out.arrowStart);
    out.arrowEnd = typeof out.arrowEnd === 'boolean' ? out.arrowEnd : true;
    const style = isObject(out.style) ? out.style : {};
    out.style = { color: '#111827', width: 2, opacity: 1, dash: 'solid', ...style };
  } else if (kind === 'table') {
    if (!Array.isArray(out.rows)) out.rows = [['', ''], ['', '']];
    const style = isObject(out.style) ? out.style : {};
    out.style = { borderColor: '#D4D4D8', headerFill: '#F4F4F5', cellFill: '#FFFFFF', textColor: '#111827', fontSize: 14, fontFamily: 'Inter', ...style };
  }
  return out;
}

function normalize(raw: Json): Json {
  const doc: Json = { ...raw };
  doc.format = 'sketrix';
  doc.version = CURRENT_VERSION;
  doc.id = str(doc.id, `doc-${Date.now()}`);
  doc.title = str(doc.title, 'Untitled');
  doc.workspace = mapWorkspace(doc.workspace);
  doc.width = num(doc.width, 1280);
  doc.height = num(doc.height, 720);
  doc.infinite = typeof doc.infinite === 'boolean' ? doc.infinite : doc.workspace === 'whiteboard';

  const layers = Array.isArray(doc.layers) && doc.layers.length > 0 ? (doc.layers as Json[]) : [{ id: 'layer-1', name: 'Layer 1' }];
  const layerIds = layers.map((l, i) => str(l.id, `layer-${i + 1}`));
  doc.layers = layers.map((l, i) => ({
    id: layerIds[i],
    name: str(l.name, `Layer ${i + 1}`),
    visible: typeof l.visible === 'boolean' ? l.visible : true,
    locked: Boolean(l.locked),
    opacity: num(l.opacity, 1),
  }));
  const firstLayer = layerIds[0] ?? 'layer-1';

  const pages = Array.isArray(doc.pages) ? (doc.pages as Json[]) : [];
  if (pages.length === 0) throw new Error('Document has no pages');
  doc.pages = pages.map((page, index) => {
    const p: Json = { ...page };
    p.id = str(p.id, `page-${index + 1}`);
    p.title = str(p.title, '');
    p.background = { ...defaultBackground(), ...(isObject(p.background) ? p.background : {}) };
    p.notes = str(p.notes, '');
    const objects = Array.isArray(p.objects) ? (p.objects as Json[]) : [];
    p.objects = objects.map((o) => {
      const obj = ensureObjectDefaults(o, firstLayer);
      if (!layerIds.includes(String(obj.layerId))) obj.layerId = firstLayer;
      return obj;
    });
    return p;
  });
  doc.assets = isObject(doc.assets) ? doc.assets : {};
  doc.settings = { gridSnap: false, objectSnap: true, defaultFont: 'Inter', autosaveSeconds: 30, ...(isObject(doc.settings) ? doc.settings : {}) };
  doc.meta = { createdAt: Date.now(), updatedAt: Date.now(), appVersion: '0.1.0', createdWith: 'Sketrix', ...(isObject(doc.meta) ? doc.meta : {}) };
  return doc;
}

/** Migrate any supported Sketrix JSON value to the current document format. */
export function migrateDocument(raw: unknown): SketrixDocument {
  if (!isObject(raw)) throw new Error('Document is not a JSON object');
  if (typeof raw.format === 'string' && raw.format !== 'sketrix') {
    throw new Error(`Unsupported document format '${raw.format}'. Only Sketrix documents can be opened.`);
  }
  const version = typeof raw.version === 'number' ? raw.version : 0;
  if (version > CURRENT_VERSION) {
    throw new Error(`This document uses format version ${version}, but this version of Sketrix supports up to version ${CURRENT_VERSION}. Update Sketrix to open it.`);
  }
  let value: Json = { ...raw };
  if (version === 0) value = migrateV0(value);
  if (num(value.version, 1) === 1) value = migrateV1(value);
  const normalized = normalize(value) as unknown as SketrixDocument;
  validateDocument(normalized);
  return normalized;
}

/** Validate a current-version document. Throws an Error with a user-facing message. */
export function validateDocument(doc: SketrixDocument): void {
  if (doc.format !== 'sketrix') throw new Error('Unsupported document format');
  if (doc.version !== CURRENT_VERSION) throw new Error(`Document version ${doc.version} is not current`);
  if (!doc.id) throw new Error('Document id is missing');
  if (!['whiteboard', 'notebook', 'presentation', 'pdf'].includes(doc.workspace)) throw new Error(`Unknown workspace type: ${doc.workspace}`);
  if (!(doc.width > 0) || !(doc.height > 0)) throw new Error('Document dimensions must be positive');
  if (!Array.isArray(doc.pages) || doc.pages.length === 0) throw new Error('Document has no pages');
  if (!Array.isArray(doc.layers) || doc.layers.length === 0) throw new Error('Document has no layers');
  const layerIds = new Set(doc.layers.map((l) => l.id));
  const pageIds = new Set<string>();
  const objectIds = new Set<string>();
  for (const page of doc.pages) {
    if (!page.id || pageIds.has(page.id)) throw new Error('Document contains a page with a missing or duplicate id');
    pageIds.add(page.id);
    for (const obj of page.objects as SketrixObject[]) {
      if (!obj.id || objectIds.has(obj.id)) throw new Error('Document contains an object with a missing or duplicate id');
      objectIds.add(obj.id);
      if (!layerIds.has(obj.layerId)) throw new Error(`Object '${obj.id}' references a missing layer`);
    }
  }
}

export function serializeDocument(doc: SketrixDocument): string {
  return JSON.stringify(doc);
}

export function parseDocumentJson(text: string): SketrixDocument {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new Error(`The file is not valid JSON: ${(error as Error).message}`);
  }
  return migrateDocument(raw);
}

export type { SketrixPage };
