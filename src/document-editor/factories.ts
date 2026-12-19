// Document, page and object factories plus built-in templates.

import type {
  BackgroundSettings,
  ConnectorObject,
  ConnectorStyle,
  ImageObject,
  Layer,
  ShapeKind,
  ShapeObject,
  ShapeStyle,
  SketrixDocument,
  SketrixObject,
  SketrixPage,
  StickyObject,
  StickyStyle,
  StrokeObject,
  StrokePoint,
  StrokeStyle,
  TableObject,
  TableStyle,
  TextContent,
  TextObject,
  TextParagraph,
  TextStyle,
  WorkspaceType,
} from '../types';
import { DEFAULT_SHAPE_STYLE, DEFAULT_STICKY_STYLE, DEFAULT_TEXT_STYLE } from '../drawing-tools/presets';

export function createId(prefix = 'obj'): string {
  const rand = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID().slice(0, 8) : Math.random().toString(36).slice(2, 10);
  return `${prefix}-${Date.now().toString(36)}-${rand}`;
}

export function defaultBackground(overrides: Partial<BackgroundSettings> = {}): BackgroundSettings {
  return { color: '#FFFFFF', pattern: 'none', gridSize: 24, gridColor: '#D4D4D8', ...overrides };
}

export function createPage(overrides: Partial<SketrixPage> = {}): SketrixPage {
  return {
    id: createId('page'),
    title: '',
    background: defaultBackground(),
    objects: [],
    notes: '',
    ...overrides,
  };
}

export function createLayer(name: string): Layer {
  return { id: createId('layer'), name, visible: true, locked: false, opacity: 1 };
}

export interface TemplateDef {
  id: string;
  name: string;
  description: string;
  workspace: WorkspaceType;
  width: number;
  height: number;
  infinite: boolean;
  background: BackgroundSettings;
  pages: number;
  pageTitles?: string[];
}

export const DOCUMENT_TEMPLATES: TemplateDef[] = [
  { id: 'whiteboard-blank', name: 'Blank whiteboard', description: 'Infinite canvas for freeform thinking', workspace: 'whiteboard', width: 1280, height: 720, infinite: true, background: defaultBackground({ color: '#F8FAFC', pattern: 'none' }), pages: 1 },
  { id: 'whiteboard-dots', name: 'Dotted whiteboard', description: 'Infinite canvas with a subtle dot grid', workspace: 'whiteboard', width: 1280, height: 720, infinite: true, background: defaultBackground({ color: '#F8FAFC', pattern: 'dots', gridSize: 28, gridColor: '#CBD5E1' }), pages: 1 },
  { id: 'whiteboard-grid', name: 'Grid whiteboard', description: 'Infinite canvas with a square grid', workspace: 'whiteboard', width: 1280, height: 720, infinite: true, background: defaultBackground({ color: '#FFFFFF', pattern: 'grid', gridSize: 24, gridColor: '#E2E8F0' }), pages: 1 },
  { id: 'notebook-lined', name: 'Lined notebook', description: 'A4 portrait pages with ruled lines', workspace: 'notebook', width: 794, height: 1123, infinite: false, background: defaultBackground({ color: '#FFFDF7', pattern: 'lines', gridSize: 32, gridColor: '#DBEAFE' }), pages: 1 },
  { id: 'notebook-grid', name: 'Grid notebook', description: 'A4 portrait pages with a graph grid', workspace: 'notebook', width: 794, height: 1123, infinite: false, background: defaultBackground({ color: '#FFFFFF', pattern: 'grid', gridSize: 24, gridColor: '#E2E8F0' }), pages: 1 },
  { id: 'notebook-dots', name: 'Dot notebook', description: 'A4 portrait pages with a dot grid', workspace: 'notebook', width: 794, height: 1123, infinite: false, background: defaultBackground({ color: '#FFFFFF', pattern: 'dots', gridSize: 24, gridColor: '#CBD5E1' }), pages: 1 },
  { id: 'presentation-16-9', name: 'Presentation 16:9', description: 'Widescreen slides (1280 × 720)', workspace: 'presentation', width: 1280, height: 720, infinite: false, background: defaultBackground(), pages: 1, pageTitles: ['Title slide'] },
  { id: 'presentation-4-3', name: 'Presentation 4:3', description: 'Classic slides (1024 × 768)', workspace: 'presentation', width: 1024, height: 768, infinite: false, background: defaultBackground(), pages: 1, pageTitles: ['Title slide'] },
  // Educational boards (classroom presets: grid density + ruled guides per subject)
  { id: 'wb-math-grid', name: 'Mathematics grid', description: 'Square grid for working and graphs', workspace: 'whiteboard', width: 1280, height: 720, infinite: true, background: defaultBackground({ color: '#FFFFFF', pattern: 'grid', gridSize: 20, gridColor: '#C7D2FE' }), pages: 1 },
  { id: 'wb-graph-paper', name: 'Graph paper', description: 'Fine grid for plotting and sketches', workspace: 'whiteboard', width: 1280, height: 720, infinite: true, background: defaultBackground({ color: '#FFFFFF', pattern: 'grid', gridSize: 14, gridColor: '#E2E8F0' }), pages: 1 },
  { id: 'wb-engineering', name: 'Engineering grid', description: 'Coarse grid for diagrams and scale drawing', workspace: 'whiteboard', width: 1280, height: 720, infinite: true, background: defaultBackground({ color: '#FFFEF7', pattern: 'grid', gridSize: 32, gridColor: '#BFDBFE' }), pages: 1 },
  { id: 'wb-lined-board', name: 'Lined board', description: 'Ruled lines for writing and language lessons', workspace: 'whiteboard', width: 1280, height: 720, infinite: true, background: defaultBackground({ color: '#FFFDF7', pattern: 'lines', gridSize: 36, gridColor: '#FDE68A' }), pages: 1 },
  { id: 'wb-music-staff', name: 'Music notation', description: 'Ruled staff lines for composition', workspace: 'whiteboard', width: 1280, height: 720, infinite: true, background: defaultBackground({ color: '#FFFFFF', pattern: 'lines', gridSize: 18, gridColor: '#CBD5E1' }), pages: 1 },
  { id: 'wb-geometry-dots', name: 'Geometry dots', description: 'Dot grid for construction and geometry', workspace: 'whiteboard', width: 1280, height: 720, infinite: true, background: defaultBackground({ color: '#FFFFFF', pattern: 'dots', gridSize: 24, gridColor: '#94A3B8' }), pages: 1 },
  { id: 'notebook-blank', name: 'Blank notebook', description: 'A4 portrait pages, no ruling', workspace: 'notebook', width: 794, height: 1123, infinite: false, background: defaultBackground({ color: '#FFFFFF', pattern: 'none' }), pages: 1 },
  // Teaching boards (dark, high-contrast ink for projector/classroom use)
  { id: 'board-black', name: 'Classroom blackboard', description: 'Dark board for bright chalk-style ink', workspace: 'whiteboard', width: 1920, height: 1080, infinite: true, background: defaultBackground({ color: '#0C0F12', pattern: 'none' }), pages: 1 },
  { id: 'board-green', name: 'Deep green board', description: 'Traditional chalkboard green', workspace: 'whiteboard', width: 1920, height: 1080, infinite: true, background: defaultBackground({ color: '#0E2019', pattern: 'none' }), pages: 1 },
];

export function createDocument(opts: { title?: string; templateId?: string; workspace?: WorkspaceType; width?: number; height?: number; infinite?: boolean; background?: BackgroundSettings } = {}): SketrixDocument {
  const template = DOCUMENT_TEMPLATES.find((t) => t.id === opts.templateId) ?? DOCUMENT_TEMPLATES[0];
  const workspace = opts.workspace ?? template.workspace;
  const now = Date.now();
  const pages: SketrixPage[] = [];
  for (let i = 0; i < Math.max(1, template.pages); i += 1) {
    pages.push(createPage({ title: template.pageTitles?.[i] ?? '', background: { ...(opts.background ?? template.background) } }));
  }
  return {
    format: 'sketrix',
    version: 2,
    id: createId('doc'),
    title: opts.title?.trim() || 'Untitled',
    workspace,
    width: opts.width ?? template.width,
    height: opts.height ?? template.height,
    infinite: opts.infinite ?? (workspace === 'whiteboard' ? template.infinite : false),
    pages,
    layers: [{ id: 'layer-1', name: 'Layer 1', visible: true, locked: false, opacity: 1 }],
    assets: {},
    settings: { gridSnap: false, objectSnap: true, defaultFont: 'Inter', autosaveSeconds: 30 },
    meta: { createdAt: now, updatedAt: now, appVersion: '0.1.0', createdWith: 'Sketrix' },
  };
}

export function emptyParagraph(align: TextStyle['align'] = 'left', lineHeight = 1.35): TextParagraph {
  return { runs: [{ text: '' }], align, list: 'none', lineHeight };
}

export function paragraphsFromPlainText(text: string, style?: Partial<TextStyle>): TextParagraph[] {
  const align = style?.align ?? 'left';
  const lineHeight = style?.lineHeight ?? 1.35;
  const lines = text.split('\n');
  return lines.map((line) => ({ runs: [{ text: line }], align, list: 'none', lineHeight }));
}

export function plainTextFromParagraphs(paragraphs: TextParagraph[]): string {
  return paragraphs.map((p) => p.runs.map((r) => r.text).join('')).join('\n');
}

export function createTextObject(opts: { x: number; y: number; width?: number; height?: number; text?: string; style?: Partial<TextStyle>; layerId: string; id?: string }): TextObject {
  const style: TextStyle = { ...DEFAULT_TEXT_STYLE, ...opts.style };
  const paragraphs = paragraphsFromPlainText(opts.text ?? '', style);
  const content: TextContent = { paragraphs };
  const width = opts.width ?? 320;
  const lines = Math.max(1, paragraphs.length);
  const height = opts.height ?? Math.max(style.fontSize * style.lineHeight * lines + style.padding * 2 + 4, 36);
  return {
    id: opts.id ?? createId('text'),
    type: 'text',
    layerId: opts.layerId,
    x: opts.x,
    y: opts.y,
    width,
    height,
    rotation: 0,
    opacity: 1,
    locked: false,
    content,
    style,
  };
}

export function createStickyObject(opts: { x: number; y: number; text?: string; style?: Partial<StickyStyle>; layerId: string; width?: number; height?: number }): StickyObject {
  return {
    id: createId('sticky'),
    type: 'sticky',
    layerId: opts.layerId,
    x: opts.x,
    y: opts.y,
    width: opts.width ?? 200,
    height: opts.height ?? 160,
    rotation: 0,
    opacity: 1,
    locked: false,
    text: opts.text ?? '',
    style: { ...DEFAULT_STICKY_STYLE, ...opts.style },
  };
}

export function createShapeObject(opts: { shape: ShapeKind; x: number; y: number; width: number; height: number; style?: Partial<ShapeStyle>; layerId: string; text?: string; points?: { x: number; y: number }[] }): ShapeObject {
  return {
    id: createId('shape'),
    type: 'shape',
    layerId: opts.layerId,
    x: opts.x,
    y: opts.y,
    width: Math.max(1, opts.width),
    height: Math.max(1, opts.height),
    rotation: 0,
    opacity: 1,
    locked: false,
    shape: opts.shape,
    style: { ...DEFAULT_SHAPE_STYLE, ...opts.style },
    ...(opts.text ? { text: opts.text } : {}),
    ...(opts.points ? { points: opts.points } : {}),
  };
}

export function createConnectorObject(opts: {
  start: { x: number; y: number; objectId?: string | null; anchor?: string | null };
  end: { x: number; y: number; objectId?: string | null; anchor?: string | null };
  routing?: ConnectorObject['routing'];
  arrowStart?: boolean;
  arrowEnd?: boolean;
  style?: Partial<ConnectorStyle>;
  layerId: string;
}): ConnectorObject {
  const minX = Math.min(opts.start.x, opts.end.x);
  const minY = Math.min(opts.start.y, opts.end.y);
  return {
    id: createId('conn'),
    type: 'connector',
    layerId: opts.layerId,
    x: minX,
    y: minY,
    width: Math.abs(opts.end.x - opts.start.x),
    height: Math.abs(opts.end.y - opts.start.y),
    rotation: 0,
    opacity: 1,
    locked: false,
    start: { ...opts.start },
    end: { ...opts.end },
    routing: opts.routing ?? 'straight',
    arrowStart: opts.arrowStart ?? false,
    arrowEnd: opts.arrowEnd ?? true,
    style: { color: '#334155', width: 2.5, opacity: 1, dash: 'solid', ...opts.style },
  };
}

export function createImageObject(opts: { x: number; y: number; width: number; height: number; assetId: string; naturalWidth: number; naturalHeight: number; layerId: string; mask?: ImageObject['mask'] }): ImageObject {
  return {
    id: createId('img'),
    type: 'image',
    layerId: opts.layerId,
    x: opts.x,
    y: opts.y,
    width: opts.width,
    height: opts.height,
    rotation: 0,
    opacity: 1,
    locked: false,
    assetId: opts.assetId,
    naturalWidth: opts.naturalWidth,
    naturalHeight: opts.naturalHeight,
    crop: null,
    mask: opts.mask ?? 'none',
  };
}

export function boundsOfStrokePoints(points: StrokePoint[]): { x: number; y: number; width: number; height: number } {
  if (points.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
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
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

export function createStrokeObject(points: StrokePoint[], style: StrokeStyle, layerId: string, id?: string): StrokeObject {
  const b = boundsOfStrokePoints(points);
  return {
    id: id ?? createId('stroke'),
    type: 'stroke',
    layerId,
    x: b.x,
    y: b.y,
    width: b.width,
    height: b.height,
    rotation: 0,
    opacity: 1,
    locked: false,
    points,
    style: { ...style },
  };
}

export function createTableObject(opts: { x: number; y: number; width?: number; height?: number; rows?: string[][]; style?: Partial<TableStyle>; layerId: string }): TableObject {
  const rows = opts.rows ?? [
    ['Header 1', 'Header 2', 'Header 3'],
    ['', '', ''],
    ['', '', ''],
  ];
  return {
    id: createId('table'),
    type: 'table',
    layerId: opts.layerId,
    x: opts.x,
    y: opts.y,
    width: opts.width ?? 420,
    height: opts.height ?? 140,
    rotation: 0,
    opacity: 1,
    locked: false,
    rows,
    colWidths: null,
    rowHeights: null,
    style: { borderColor: '#D4D4D8', headerFill: '#F4F4F5', cellFill: '#FFFFFF', textColor: '#111827', fontSize: 14, fontFamily: 'Inter', ...opts.style },
  };
}

/** Deep clone objects with fresh ids (used by duplicate/paste). */
export function cloneObjects(objects: SketrixObject[], offsetX = 0, offsetY = 0): SketrixObject[] {
  const groupMap = new Map<string, string>();
  return objects.map((obj) => {
    const copy = JSON.parse(JSON.stringify(obj)) as SketrixObject;
    copy.id = createId(obj.type);
    copy.x += offsetX;
    copy.y += offsetY;
    if (copy.groupId) {
      if (!groupMap.has(copy.groupId)) groupMap.set(copy.groupId, createId('grp'));
      copy.groupId = groupMap.get(copy.groupId)!;
    }
    if (copy.type === 'stroke') {
      copy.points = copy.points.map((p) => ({ ...p, x: p.x + offsetX, y: p.y + offsetY }));
    } else if (copy.type === 'connector') {
      copy.start = { ...copy.start, x: copy.start.x + offsetX, y: copy.start.y + offsetY, objectId: null };
      copy.end = { ...copy.end, x: copy.end.x + offsetX, y: copy.end.y + offsetY, objectId: null };
    }
    return copy;
  });
}
