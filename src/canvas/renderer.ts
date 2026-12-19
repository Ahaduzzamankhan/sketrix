// Canvas 2D scene renderer. Pure drawing code: it never touches React or the stores.

import type {
  Asset,
  ConnectorObject,
  ImageObject,
  ShapeObject,
  SketrixDocument,
  SketrixObject,
  SketrixPage,
  StickyObject,
  StrokeObject,
  TableObject,
  TextAlign,
  TextObject,
  TextParagraph,
  TextStyle,
  Rect,
} from '../types';
import {
  boundsFromPoints,
  boundsIntersect,
  boundsOfObjects,
  connectorPolyline,
  degToRad,
  inflateBounds,
  objectAABB,
  objectCenter,
  roundRectPath,
  traceShapePath,
} from './geometry';
import { buildRibbonPath, buildSmoothPath, decimateForDisplay, variableWidthFn } from './strokes';
import type { Rect as RectT } from '../types';

// ---------------------------------------------------------------------------- image cache

const imageCache = new Map<string, HTMLImageElement>();
const failedImages = new Set<string>();
const loadingImages = new Set<string>();
const imageListeners = new Set<() => void>();

export function onImagesChanged(listener: () => void): () => void {
  imageListeners.add(listener);
  return () => imageListeners.delete(listener);
}

export function clearImageCache(): void {
  imageCache.clear();
  failedImages.clear();
  loadingImages.clear();
}

function notifyImages() {
  for (const l of imageListeners) l();
}

function getImage(asset: Asset | undefined): HTMLImageElement | null {
  if (!asset) return null;
  const key = `${asset.id}:${asset.dataUrl.length}`;
  const cached = imageCache.get(key);
  if (cached) return cached.complete && cached.naturalWidth > 0 ? cached : null;
  if (failedImages.has(key)) return null;
  if (!loadingImages.has(key) && typeof Image !== 'undefined') {
    loadingImages.add(key);
    const img = new Image();
    img.onload = () => {
      imageCache.set(key, img);
      loadingImages.delete(key);
      notifyImages();
    };
    img.onerror = () => {
      failedImages.add(key);
      loadingImages.delete(key);
      notifyImages();
    };
    img.src = asset.dataUrl;
  }
  return null;
}

// ---------------------------------------------------------------------------- text layout

export interface LayoutDefaults {
  family: string;
  size: number;
  color: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  align: TextAlign;
  lineHeight: number;
  letterSpacing: number;
}

export interface LaidSeg {
  text: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  color: string;
  size: number;
  family: string;
  link?: string;
  x: number;
  width: number;
  font: string;
}

export interface LaidLine {
  segs: LaidSeg[];
  width: number;
  height: number;
  y: number;
  align: TextAlign;
}

export interface TextLayout {
  lines: LaidLine[];
  height: number;
}

export function fontString(size: number, family: string, bold: boolean, italic: boolean): string {
  return `${italic ? 'italic ' : ''}${bold ? '700' : '400'} ${size}px "${family}", "Segoe UI", Arial, sans-serif`;
}

function setLetterSpacing(ctx: CanvasRenderingContext2D, spacing: number): void {
  try {
    (ctx as unknown as { letterSpacing: string }).letterSpacing = spacing ? `${spacing}px` : '0px';
  } catch {
    // Older engines do not support canvas letterSpacing; text still renders.
  }
}

export function measureText(ctx: CanvasRenderingContext2D, text: string, font: string, letterSpacing: number): number {
  ctx.font = font;
  setLetterSpacing(ctx, letterSpacing);
  const w = ctx.measureText(text).width;
  return w;
}

function defaultsFromStyle(style: TextStyle): LayoutDefaults {
  return {
    family: style.fontFamily,
    size: style.fontSize,
    color: style.color,
    bold: style.bold,
    italic: style.italic,
    underline: style.underline,
    align: style.align,
    lineHeight: style.lineHeight,
    letterSpacing: style.letterSpacing,
  };
}

interface Token {
  seg: Omit<LaidSeg, 'x'>;
  space: boolean;
}

function tokenizeRun(ctx: CanvasRenderingContext2D, run: TextParagraph['runs'][number], d: LayoutDefaults, letterSpacing: number): Token[][] {
  const size = Math.max(1, run.size ?? d.size);
  const bold = run.bold ?? d.bold;
  const italic = run.italic ?? d.italic;
  const underline = run.underline ?? d.underline;
  const color = run.color ?? d.color;
  const family = run.family ?? d.family;
  const font = fontString(size, family, bold, italic);
  const chunks: Token[][] = [[]];
  const lines = (run.text ?? '').split('\n');
  for (let li = 0; li < lines.length; li += 1) {
    if (li > 0) chunks.push([]);
    const text = lines[li];
    const target = chunks[chunks.length - 1];
    let buf = '';
    let space: boolean | null = null;
    const flush = () => {
      if (!buf) return;
      target.push({
        seg: { text: buf, bold, italic, underline, color, size, family, link: run.link, width: measureText(ctx, buf, font, letterSpacing), font },
        space: Boolean(space),
      });
      buf = '';
    };
    for (const ch of text) {
      const isSpace = ch === ' ' || ch === '\t';
      if (space !== null && space !== isSpace) flush();
      space = isSpace;
      buf += ch;
    }
    flush();
  }
  return chunks;
}

function mergeSeg(list: LaidSeg[], seg: LaidSeg, x: number): void {
  const last = list[list.length - 1];
  if (last && last.bold === seg.bold && last.italic === seg.italic && last.underline === seg.underline && last.color === seg.color && last.size === seg.size && last.family === seg.family && (last.link ?? '') === (seg.link ?? '')) {
    last.text += seg.text;
    last.width += seg.width;
    return;
  }
  list.push({ ...seg, x });
}

/** Lay out rich-text paragraphs for canvas drawing. */
export function layoutParagraphs(ctx: CanvasRenderingContext2D, paragraphs: TextParagraph[], d: LayoutDefaults, boxWidth: number): TextLayout {
  const lines: LaidLine[] = [];
  let y = 0;
  const box = Math.max(16, boxWidth);
  let number = 1;
  let prevList = 'none';

  for (let pi = 0; pi < paragraphs.length; pi += 1) {
    const para = paragraphs[pi];
    const runs = para.runs ?? [];
    const align = para.align ?? d.align;
    const list = para.list ?? 'none';
    const lineFactor = Math.max(0.5, para.lineHeight ?? d.lineHeight);
    const firstRun = runs.find((r) => (r.text ?? '').length > 0) ?? runs[0] ?? {};
    if (list === 'numbered' && prevList !== 'numbered') number = 1;
    const marker = list === 'bullet' ? '•  ' : list === 'numbered' ? `${number}.  ` : null;
    const continuation = marker && list === 'numbered' ? ' '.repeat(marker.length) : null;

    const markerStyle = {
      bold: firstRun.bold ?? d.bold,
      italic: firstRun.italic ?? d.italic,
      underline: false,
      color: firstRun.color ?? d.color,
      size: Math.max(1, firstRun.size ?? d.size),
      family: firstRun.family ?? d.family,
      link: undefined as string | undefined,
      width: 0,
      font: '',
    };
    const markerSeg = (text: string): LaidSeg => {
      const font = fontString(markerStyle.size, markerStyle.family, markerStyle.bold, markerStyle.italic);
      return { ...markerStyle, text, width: measureText(ctx, text, font, d.letterSpacing), font, x: 0 };
    };

    const chunks: Token[][] = [[]];
    for (const run of runs) {
      const runChunks = tokenizeRun(ctx, run, d, d.letterSpacing);
      chunks[chunks.length - 1].push(...runChunks[0]);
      for (let ci = 1; ci < runChunks.length; ci += 1) chunks.push(runChunks[ci]);
    }

    let cur: LaidSeg[] = [];
    let curW = 0;
    let firstLine = true;
    let lineSize = d.size;
    let lineH = d.size * lineFactor;

    const finish = () => {
      lines.push({ segs: cur, width: curW, height: lineH, y, align });
      y += lineH;
      cur = [];
      curW = 0;
      firstLine = false;
      lineSize = d.size;
      lineH = d.size * lineFactor;
    };

    for (let ci = 0; ci < chunks.length; ci += 1) {
      if (ci > 0) finish();
      for (const token of chunks[ci]) {
        if (token.space && cur.length === 0) continue;
        if (!token.space && cur.length > 0 && curW + token.seg.width > box) {
          finish();
        }
        if (cur.length === 0) {
          if (firstLine && marker) {
            const m = markerSeg(marker);
            cur.push(m);
            curW += m.width;
          } else if (!firstLine && continuation) {
            const m = markerSeg(continuation);
            cur.push(m);
            curW += m.width;
          }
        }
        lineSize = Math.max(lineSize, token.seg.size);
        lineH = Math.max(lineH, token.seg.size * lineFactor);
        mergeSeg(cur, { ...token.seg, x: 0 }, curW);
        curW += token.seg.width;
      }
    }
    if (curW > 0 || list === 'numbered' || (chunks.length === 1 && chunks[0].length === 0)) {
      if (cur.length === 0 && marker && firstLine) {
        const m = markerSeg(marker);
        cur.push(m);
        curW += m.width;
      }
      finish();
    } else if (pi + 1 < paragraphs.length) {
      y += d.size * lineFactor;
    }
    prevList = list;
  }

  if (lines.length === 0) {
    lines.push({ segs: [], width: 0, height: d.size * d.lineHeight, y: 0, align: d.align });
    y = d.size * d.lineHeight;
  }
  return { lines, height: y };
}

function drawLayout(ctx: CanvasRenderingContext2D, layout: TextLayout, opts: { boxWidth: number; padding: number; offsetX?: number; offsetY: number }): void {
  const contentW = Math.max(0, opts.boxWidth - opts.padding * 2);
  const ox = opts.offsetX ?? 0;
  ctx.textBaseline = 'alphabetic';
  setLetterSpacing(ctx, 0);
  for (const line of layout.lines) {
    let x =
      opts.padding +
      ox +
      (line.align === 'center' ? Math.max(0, (contentW - line.width) / 2) : line.align === 'right' ? Math.max(0, contentW - line.width) : 0);
    const maxSize = line.segs.reduce((m, s) => Math.max(m, s.size), 0) || 1;
    const baseline = opts.offsetY + line.y + line.height * 0.5 + maxSize * 0.34;
    for (const seg of line.segs) {
      if (seg.text) {
        ctx.font = seg.font;
        ctx.fillStyle = seg.color;
        ctx.fillText(seg.text, x, baseline);
        if (seg.underline) {
          ctx.fillRect(x, baseline + seg.size * 0.1, seg.width, Math.max(1, seg.size * 0.06));
        }
      }
      x += seg.width;
    }
  }
}

const textLayoutCache = new WeakMap<TextObject, TextLayout>();

function getTextObjectLayout(ctx: CanvasRenderingContext2D, obj: TextObject): TextLayout {
  const cached = textLayoutCache.get(obj);
  if (cached) return cached;
  const d = defaultsFromStyle(obj.style);
  const layout = layoutParagraphs(ctx, obj.content.paragraphs, d, obj.width - obj.style.padding * 2);
  textLayoutCache.set(obj, layout);
  return layout;
}

function plainLayout(ctx: CanvasRenderingContext2D, text: string, d: LayoutDefaults, boxWidth: number, align: TextAlign): TextLayout {
  const paragraphs: TextParagraph[] = text.split('\n').map((line) => ({ runs: [{ text: line }], align, list: 'none', lineHeight: d.lineHeight }));
  return layoutParagraphs(ctx, paragraphs, { ...d, align }, boxWidth);
}

// ---------------------------------------------------------------------------- background

function drawPattern(ctx: CanvasRenderingContext2D, rect: Rect, gridSize: number, gridColor: string, pattern: string): void {
  const g = Math.max(4, gridSize);
  if ((rect.w / g) * (rect.h / g) > 60000) return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.x, rect.y, rect.w, rect.h);
  ctx.clip();
  if (pattern === 'dots') {
    ctx.fillStyle = gridColor;
    const size = Math.max(1.4, Math.min(2.4, g * 0.075));
    const startX = Math.floor(rect.x / g) * g + g;
    const startY = Math.floor(rect.y / g) * g + g;
    for (let y = startY; y < rect.y + rect.h; y += g) {
      for (let x = startX; x < rect.x + rect.w; x += g) {
        ctx.fillRect(x - size / 2, y - size / 2, size, size);
      }
    }
  } else {
    ctx.strokeStyle = gridColor;
    ctx.lineWidth = 1;
    ctx.beginPath();
    const startX = Math.floor(rect.x / g) * g;
    const startY = Math.floor(rect.y / g) * g;
    if (pattern === 'grid' || pattern === 'lines') {
      for (let y = startY; y <= rect.y + rect.h; y += g) {
        ctx.moveTo(rect.x, y);
        ctx.lineTo(rect.x + rect.w, y);
      }
    }
    if (pattern === 'grid') {
      for (let x = startX; x <= rect.x + rect.w; x += g) {
        ctx.moveTo(x, rect.y);
        ctx.lineTo(x, rect.y + rect.h);
      }
    }
    ctx.lineWidth = 1 / Math.max(0.2, ctx.getTransform().a);
    ctx.stroke();
  }
  ctx.restore();
}

function applyDash(ctx: CanvasRenderingContext2D, dash: string, width: number): void {
  const w = Math.max(0.5, width);
  if (dash === 'dashed') ctx.setLineDash([w * 3 + 2, w * 2 + 2]);
  else if (dash === 'dotted') ctx.setLineDash([Math.max(0.6, w * 0.6), w * 1.8 + 1]);
  else ctx.setLineDash([]);
}

// ---------------------------------------------------------------------------- object drawing

function drawStrokeObject(ctx: CanvasRenderingContext2D, obj: StrokeObject): void {
  const st = obj.style;
  const raw = decimateForDisplay(obj.points);
  if (raw.length === 0) return;
  const alpha = Math.max(0, Math.min(1, st.opacity));
  ctx.save();
  ctx.lineJoin = 'round';
  const baseW = Math.max(0.4, st.width);

  if (raw.length === 1 && st.tool !== 'fountain' && st.tool !== 'brush' && st.tool !== 'calligraphy') {
    ctx.globalAlpha = alpha * (st.tool === 'highlighter' ? 0.4 : st.tool === 'pencil' ? 0.7 : 1);
    ctx.fillStyle = st.color;
    ctx.beginPath();
    ctx.arc(raw[0].x, raw[0].y, st.tool === 'highlighter' ? baseW / 2 : Math.max(0.9, baseW / 2), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }

  switch (st.tool) {
    case 'fountain':
    case 'brush':
    case 'calligraphy': {
      ctx.globalAlpha = alpha;
      ctx.fillStyle = st.color;
      ctx.fill(buildRibbonPath(raw, variableWidthFn(st, baseW)));
      break;
    }
    case 'pencil':
    case 'textured': {
      const path = buildSmoothPath(raw, st.smoothing);
      const pencil = st.tool === 'pencil';
      ctx.strokeStyle = st.color;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      const tex = st.texture || (pencil ? 0.6 : 0.9);
      ctx.globalAlpha = alpha * (pencil ? 0.58 : 0.74);
      ctx.lineWidth = baseW * 0.85;
      ctx.stroke(path);
      const passes = pencil ? 2 : 3;
      for (let k = 0; k < passes; k += 1) {
        const seed = (st.seed || 1) + k * 17;
        ctx.save();
        ctx.globalAlpha = alpha * (pencil ? 0.22 : 0.3) * tex;
        ctx.translate((((seed * 13) % 7) / 7 - 0.5) * baseW * 0.5, (((seed * 7) % 7) / 7 - 0.5) * baseW * 0.5);
        ctx.setLineDash(pencil ? [baseW * 0.5, baseW * 1.1 + k * 0.7] : [baseW * 0.22, baseW * 1.5]);
        ctx.lineWidth = baseW * (0.35 + 0.14 * k);
        ctx.stroke(path);
        ctx.restore();
      }
      break;
    }
    case 'highlighter': {
      ctx.globalCompositeOperation = 'multiply';
      ctx.globalAlpha = Math.min(1, alpha);
      ctx.strokeStyle = st.color;
      ctx.lineCap = 'butt';
      ctx.lineJoin = 'round';
      ctx.lineWidth = baseW;
      ctx.stroke(buildSmoothPath(raw, st.smoothing));
      break;
    }
    case 'marker': {
      ctx.globalAlpha = Math.min(1, alpha * 0.95);
      ctx.strokeStyle = st.color;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.lineWidth = baseW;
      ctx.stroke(buildSmoothPath(raw, st.smoothing));
      break;
    }
    case 'technical': {
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = st.color;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.lineWidth = baseW;
      ctx.stroke(buildSmoothPath(raw, 0.15));
      break;
    }
    case 'ballpoint':
    default: {
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = st.color;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      const pressure = st.pressureSize && raw.some((p) => p.p !== undefined);
      if (pressure) {
        ctx.fillStyle = st.color;
        ctx.fill(buildRibbonPath(raw, (i, total, prev) => {
          const p = Math.max(0.2, Math.min(1, prev?.p ?? 0.5));
          return Math.max(0.5, baseW * (0.72 + 0.52 * p));
        }));
      } else {
        ctx.lineWidth = baseW;
        ctx.stroke(buildSmoothPath(raw, st.smoothing));
      }
    }
  }
  ctx.restore();
}

function drawShapeObject(ctx: CanvasRenderingContext2D, obj: ShapeObject): void {
  const { width: w, height: h } = obj;
  if (w <= 0 || h <= 0) return;
  ctx.save();
  ctx.translate(obj.x, obj.y);
  ctx.beginPath();
  traceShapePath(ctx, obj.shape, w, h, obj.points);
  if (obj.style.fill) {
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, obj.style.fillOpacity));
    ctx.fillStyle = obj.style.fill;
    if (obj.style.shadow) {
      ctx.shadowColor = 'rgba(15, 23, 42, 0.28)';
      ctx.shadowBlur = 16;
      ctx.shadowOffsetY = 6;
    }
    ctx.fill();
    ctx.restore();
  }
  if (obj.style.stroke && obj.style.strokeWidth > 0) {
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, obj.style.opacity));
    ctx.strokeStyle = obj.style.stroke;
    ctx.lineWidth = obj.style.strokeWidth;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    applyDash(ctx, obj.style.dash, obj.style.strokeWidth);
    ctx.stroke();
    ctx.restore();
  }
  if (obj.text && obj.text.trim()) {
    const d: LayoutDefaults = { family: 'Inter', size: 14, color: '#111827', bold: false, italic: false, underline: false, align: 'center', lineHeight: 1.3, letterSpacing: 0 };
    const layout = plainLayout(ctx, obj.text, d, Math.max(16, w - 16), 'center');
    ctx.save();
    ctx.beginPath();
    traceShapePath(ctx, obj.shape, w, h, obj.points);
    ctx.clip();
    drawLayout(ctx, layout, { boxWidth: w, padding: 8, offsetY: Math.max(4, (h - layout.height) / 2) });
    ctx.restore();
  }
  ctx.restore();
}

function drawTextObject(ctx: CanvasRenderingContext2D, obj: TextObject): void {
  const st = obj.style;
  ctx.save();
  ctx.translate(obj.x, obj.y);
  if (st.backgroundColor) {
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, obj.opacity));
    ctx.fillStyle = st.backgroundColor;
    roundRectPath(ctx, 0, 0, obj.width, obj.height, 4);
    ctx.fill();
    ctx.restore();
  }
  ctx.globalAlpha = Math.max(0, Math.min(1, obj.opacity));
  const layout = getTextObjectLayout(ctx, obj);
  drawLayout(ctx, layout, { boxWidth: obj.width, padding: st.padding, offsetY: st.padding });
  ctx.restore();
}

function drawStickyObject(ctx: CanvasRenderingContext2D, obj: StickyObject): void {
  ctx.save();
  ctx.translate(obj.x, obj.y);
  ctx.save();
  ctx.shadowColor = 'rgba(15, 23, 42, 0.22)';
  ctx.shadowBlur = 14;
  ctx.shadowOffsetY = 6;
  ctx.fillStyle = obj.style.fill;
  roundRectPath(ctx, 0, 0, obj.width, obj.height, 6);
  ctx.fill();
  ctx.restore();
  ctx.save();
  roundRectPath(ctx, 0, 0, obj.width, obj.height, 6);
  ctx.clip();
  const d: LayoutDefaults = {
    family: obj.style.fontFamily,
    size: obj.style.fontSize,
    color: obj.style.textColor,
    bold: false,
    italic: false,
    underline: false,
    align: 'left',
    lineHeight: 1.35,
    letterSpacing: 0,
  };
  const layout = plainLayout(ctx, obj.text || '', d, Math.max(16, obj.width - 24), 'left');
  drawLayout(ctx, layout, { boxWidth: obj.width, padding: 12, offsetY: 12 });
  ctx.restore();
  ctx.restore();
}

function drawImageObject(ctx: CanvasRenderingContext2D, obj: ImageObject, assets: Record<string, Asset>): void {
  ctx.save();
  ctx.translate(obj.x, obj.y);
  const w = obj.width;
  const h = obj.height;
  const asset = assets[obj.assetId];
  const img = getImage(asset);
  ctx.beginPath();
  if (obj.mask === 'circle') {
    ctx.ellipse(w / 2, h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
  } else if (obj.mask === 'rounded') {
    roundRectPath(ctx, 0, 0, w, h, 12);
  } else {
    ctx.rect(0, 0, w, h);
  }
  if (!img) {
    ctx.fillStyle = failedImages.has(`${asset?.id}:${asset?.dataUrl.length}`) ? 'rgba(148,163,184,0.25)' : 'rgba(148,163,184,0.16)';
    ctx.fill();
    ctx.save();
    ctx.clip();
    ctx.strokeStyle = 'rgba(100,116,139,0.7)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(4, 4, Math.max(1, w - 8), Math.max(1, h - 8));
    ctx.fillStyle = 'rgba(71,85,105,0.9)';
    ctx.font = `500 ${Math.max(10, Math.min(14, w / 9))}px Inter, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(failedImages.has(`${asset?.id}:${asset?.dataUrl.length}`) ? 'Image unavailable' : 'Loading image…', w / 2, h / 2);
    ctx.restore();
    ctx.restore();
    return;
  }
  ctx.clip();
  ctx.globalAlpha = Math.max(0, Math.min(1, obj.opacity));
  const iw = img.naturalWidth || asset?.dataUrl.length || 1;
  const ih = img.naturalHeight || 1;
  const crop = obj.crop ?? { x: 0, y: 0, width: 1, height: 1 };
  const sx = crop.x * img.naturalWidth;
  const sy = crop.y * img.naturalHeight;
  const sw = Math.max(1, crop.width * img.naturalWidth);
  const sh = Math.max(1, crop.height * img.naturalHeight);
  void iw;
  void ih;
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, w, h);
  ctx.restore();
}

function drawArrowHead(ctx: CanvasRenderingContext2D, tip: { x: number; y: number }, from: { x: number; y: number }, size: number, color: string): void {
  const dx = tip.x - from.x;
  const dy = tip.y - from.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return;
  const ux = dx / len;
  const uy = dy / len;
  const bx = tip.x - ux * size;
  const by = tip.y - uy * size;
  const half = size * 0.42;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(tip.x, tip.y);
  ctx.lineTo(bx - uy * half, by + ux * half);
  ctx.lineTo(bx + uy * half, by - ux * half);
  ctx.closePath();
  ctx.fill();
}

function drawConnectorObject(ctx: CanvasRenderingContext2D, obj: ConnectorObject): void {
  const pts = connectorPolyline(obj);
  if (pts.length < 2) return;
  const st = obj.style;
  const width = Math.max(0.5, st.width);
  const arrowLen = Math.max(10, width * 4);
  const tipEnd = pts[pts.length - 1];
  const tipStart = pts[0];
  const linePts = pts.map((p) => ({ ...p }));
  const trim = (from: { x: number; y: number }, to: { x: number; y: number }, atStart: boolean) => {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) return;
    const r = Math.min(1, (arrowLen * 0.82) / len);
    if (atStart) {
      linePts[1] = { x: from.x + dx * r, y: from.y + dy * r };
    } else {
      linePts[linePts.length - 2] = { x: to.x - dx * r, y: to.y - dy * r };
    }
  };
  if (obj.arrowEnd) trim(pts[pts.length - 2], tipEnd, false);
  if (obj.arrowStart) trim(pts[0], pts[1], true);

  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, st.opacity));
  ctx.strokeStyle = st.color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  applyDash(ctx, st.dash, width);
  ctx.beginPath();
  ctx.moveTo(linePts[0].x, linePts[0].y);
  for (let i = 1; i < linePts.length; i += 1) ctx.lineTo(linePts[i].x, linePts[i].y);
  ctx.stroke();
  ctx.setLineDash([]);
  if (obj.arrowEnd) drawArrowHead(ctx, tipEnd, linePts[linePts.length - 2], arrowLen, st.color);
  if (obj.arrowStart) drawArrowHead(ctx, tipStart, linePts[1], arrowLen, st.color);
  ctx.restore();
}

function drawTableObject(ctx: CanvasRenderingContext2D, obj: TableObject): void {
  const rows = obj.rows;
  if (!rows.length || obj.width <= 0 || obj.height <= 0) return;
  const rowCount = rows.length;
  const cols = Math.max(1, ...rows.map((r) => r.length));
  const colWidths = obj.colWidths && obj.colWidths.length === cols ? obj.colWidths : Array.from({ length: cols }, () => obj.width / cols);
  const rowHeights = obj.rowHeights && obj.rowHeights.length === rowCount ? obj.rowHeights : Array.from({ length: rowCount }, () => obj.height / rowCount);
  const st = obj.style;
  ctx.save();
  ctx.translate(obj.x, obj.y);
  let top = 0;
  for (let r = 0; r < rowCount; r += 1) {
    let left = 0;
    for (let c = 0; c < cols; c += 1) {
      const cw = colWidths[c] ?? obj.width / cols;
      const ch = rowHeights[r] ?? obj.height / rowCount;
      ctx.fillStyle = r === 0 ? st.headerFill : st.cellFill;
      ctx.fillRect(left, top, cw, ch);
      ctx.strokeStyle = st.borderColor;
      ctx.lineWidth = 1;
      ctx.strokeRect(left + 0.5, top + 0.5, cw - 1, ch - 1);
      const text = rows[r]?.[c] ?? '';
      if (text) {
        const d: LayoutDefaults = { family: st.fontFamily, size: st.fontSize, color: st.textColor, bold: r === 0, italic: false, underline: false, align: 'left', lineHeight: 1.25, letterSpacing: 0 };
        const layout = plainLayout(ctx, text, d, Math.max(8, cw - 12), 'left');
        ctx.save();
        ctx.beginPath();
        ctx.rect(left, top, cw, ch);
        ctx.clip();
        drawLayout(ctx, layout, { boxWidth: cw, padding: 6, offsetX: left, offsetY: top + Math.max(2, (ch - layout.height) / 2) });
        ctx.restore();
      }
      left += cw;
    }
    top += rowHeights[r] ?? obj.height / rowCount;
  }
  ctx.restore();
}

export function drawObject(ctx: CanvasRenderingContext2D, obj: SketrixObject, doc: SketrixDocument, editingId?: string | null): void {
  if (editingId && obj.id === editingId && (obj.type === 'text' || obj.type === 'sticky' || (obj.type === 'shape' && obj.text !== undefined))) {
    return;
  }
  ctx.save();
  const c = objectCenter(obj);
  if (obj.rotation) {
    ctx.translate(c.x, c.y);
    ctx.rotate(degToRad(obj.rotation));
    ctx.translate(-c.x, -c.y);
  }
  switch (obj.type) {
    case 'stroke':
      drawStrokeObject(ctx, obj);
      break;
    case 'shape':
      drawShapeObject(ctx, obj);
      break;
    case 'text':
      drawTextObject(ctx, obj);
      break;
    case 'sticky':
      drawStickyObject(ctx, obj);
      break;
    case 'image':
      drawImageObject(ctx, obj, doc.assets);
      break;
    case 'connector':
      drawConnectorObject(ctx, obj);
      break;
    case 'table':
      drawTableObject(ctx, obj);
      break;
  }
  ctx.restore();
}

export interface DrawPageOptions {
  infinite: boolean;
  viewRect: RectT;
  editingId?: string | null;
  includeBackground?: boolean;
  cull?: boolean;
  /** Editor-only: stroke a border around fixed-size pages (exports pass false). */
  pageBorder?: boolean;
}

/** Draw a page background, PDF bitmap and visible objects in world coordinates. */
export function drawPageContent(ctx: CanvasRenderingContext2D, page: SketrixPage, doc: SketrixDocument, opts: DrawPageOptions, pdfBitmap?: HTMLCanvasElement | null): void {
  const includeBackground = opts.includeBackground !== false;
  const bg = page.background;
  ctx.save();
  const bgRect: Rect = opts.infinite ? opts.viewRect : { x: 0, y: 0, w: doc.width, h: doc.height };
  if (includeBackground) {
    if (!opts.infinite) {
      ctx.fillStyle = bg.color || '#FFFFFF';
      ctx.fillRect(bgRect.x, bgRect.y, bgRect.w, bgRect.h);
    } else if (bg.color) {
      ctx.fillStyle = bg.color;
      ctx.fillRect(bgRect.x, bgRect.y, bgRect.w, bgRect.h);
    }
  }
  if (opts.infinite) {
    // In infinite mode, viewRect is the whole visible canvas, so draw the background here.
    ctx.fillStyle = bg.color || '#FFFFFF';
    ctx.fillRect(bgRect.x, bgRect.y, bgRect.w, bgRect.h);
  }
  if (bg.pattern && bg.pattern !== 'none' && includeBackground) {
    drawPattern(ctx, bgRect, bg.gridSize, bg.gridColor, bg.pattern);
  }
  if (!opts.infinite) {
    ctx.beginPath();
    ctx.rect(0, 0, doc.width, doc.height);
    ctx.clip();
  }
  if (pdfBitmap) {
    ctx.drawImage(pdfBitmap, 0, 0, doc.width, doc.height);
  }
  const layerById = new Map(doc.layers.map((l) => [l.id, l]));
  const viewExpanded = inflateBounds(opts.viewRect, 64);
  for (const obj of page.objects) {
    const layer = layerById.get(obj.layerId);
    if (layer && !layer.visible) continue;
    if (opts.cull) {
      if (!opts.infinite && !boundsIntersect(objectAABB(obj), viewExpanded)) continue;
    }
    ctx.save();
    if (layer && layer.opacity < 1) ctx.globalAlpha = Math.max(0, layer.opacity);
    drawObject(ctx, obj, doc, opts.editingId);
    ctx.restore();
  }
  if (!opts.infinite && opts.pageBorder) {
    ctx.beginPath();
    ctx.rect(bgRect.x, bgRect.y, bgRect.w, bgRect.h);
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.28)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
  ctx.restore();
}

/** Render a page into a thumbnail canvas (used by the page navigator and presenter preview). */
export function renderPageThumbnail(canvas: HTMLCanvasElement, page: SketrixPage, doc: SketrixDocument, maxWidth = 160, maxHeight = 200, pdfBitmap?: HTMLCanvasElement | null): void {
  const dpr = Math.min(2, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  if (doc.infinite) {
    // Infinite pages have no fixed frame: fit the object bounds (origin is the
    // board centre, so content commonly sits in negative coordinates).
    const bounds = boundsOfObjects(page.objects);
    const rect = bounds && bounds.w > 0 && bounds.h > 0
      ? inflateBounds(bounds, 48)
      : { x: -doc.width / 2, y: -doc.height / 2, w: doc.width, h: doc.height };
    const scale = Math.min(maxWidth / rect.w, maxHeight / rect.h);
    const w = Math.max(1, Math.round(rect.w * scale));
    const h = Math.max(1, Math.round(rect.h * scale));
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.scale(scale, scale);
    ctx.translate(-rect.x, -rect.y);
    drawPageContent(ctx, page, doc, { infinite: true, viewRect: rect, includeBackground: true, cull: false }, pdfBitmap);
    return;
  }
  const scale = Math.min(maxWidth / doc.width, maxHeight / doc.height);
  const w = Math.max(1, Math.round(doc.width * scale));
  const h = Math.max(1, Math.round(doc.height * scale));
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.scale(scale, scale);
  drawPageContent(ctx, page, doc, { infinite: false, viewRect: { x: 0, y: 0, w: doc.width, h: doc.height }, includeBackground: true, cull: false }, pdfBitmap);
}

export function boundsOfSelectionForHandles(objs: SketrixObject[]): Rect | null {
  return boundsFromPoints(objs.flatMap((o) => objectAABB(o)).flatMap((b) => [{ x: b.x, y: b.y }, { x: b.x + b.w, y: b.y }, { x: b.x + b.w, y: b.y + b.h }, { x: b.x, y: b.y + b.h }]));
}
