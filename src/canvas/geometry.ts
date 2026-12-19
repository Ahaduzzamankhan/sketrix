// Geometry helpers shared by the canvas engine, stores, thumbnail renderer and export builder.

import type {
  AnchorName,
  BaseObject,
  ConnectorEnd,
  ConnectorObject,
  Rect,
  ShapeKind,
  ShapeObject,
  SketrixObject,
  StrokeObject,
  StrokePoint,
} from '../types';

export const clamp = (v: number, min: number, max: number): number => Math.max(min, Math.min(max, v));
export const degToRad = (deg: number): number => (deg * Math.PI) / 180;

export function normalizeRect(x1: number, y1: number, x2: number, y2: number): Rect {
  return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
}

export interface Pt {
  x: number;
  y: number;
}

export function rotatePoint(px: number, py: number, cx: number, cy: number, deg: number): Pt {
  if (!deg) return { x: px, y: py };
  const rad = degToRad(deg);
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = px - cx;
  const dy = py - cy;
  return { x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos };
}

export function objectCenter(obj: { x: number; y: number; width: number; height: number }): Pt {
  return { x: obj.x + obj.width / 2, y: obj.y + obj.height / 2 };
}

/** Corners of the object's box in world space (order: tl, tr, br, bl). */
export function objectCorners(obj: BaseObject): Pt[] {
  const c = objectCenter(obj);
  const hw = obj.width / 2;
  const hh = obj.height / 2;
  const pts = [
    { x: c.x - hw, y: c.y - hh },
    { x: c.x + hw, y: c.y - hh },
    { x: c.x + hw, y: c.y + hh },
    { x: c.x - hw, y: c.y + hh },
  ];
  return obj.rotation ? pts.map((p) => rotatePoint(p.x, p.y, c.x, c.y, obj.rotation)) : pts;
}

export function boundsFromPoints(pts: Pt[]): Rect | null {
  if (pts.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/** Axis-aligned bounding box including rotation. */
export function objectAABB(obj: BaseObject): Rect {
  if (!obj.rotation) return { x: obj.x, y: obj.y, w: Math.abs(obj.width), h: Math.abs(obj.height) };
  const b = boundsFromPoints(objectCorners(obj))!;
  return b;
}

export function unionBounds(a: Rect | null, b: Rect | null): Rect | null {
  if (!a) return b;
  if (!b) return a;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

export function boundsOfObjects(objects: SketrixObject[]): Rect | null {
  let out: Rect | null = null;
  for (const obj of objects) out = unionBounds(out, objectAABB(obj));
  return out;
}

export function inflateBounds(b: Rect, m: number): Rect {
  return { x: b.x - m, y: b.y - m, w: b.w + m * 2, h: b.h + m * 2 };
}

export function boundsIntersect(a: Rect, b: Rect): boolean {
  return a.x <= b.x + b.w && a.x + a.w >= b.x && a.y <= b.y + b.h && a.y + a.h >= b.y;
}

export function pointInBounds(p: Pt, b: Rect): boolean {
  return p.x >= b.x && p.y >= b.y && p.x <= b.x + b.w && p.y <= b.y + b.h;
}

// ---------------------------------------------------------------------------- hit testing

export function distancePointToSegment(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) return Math.hypot(p.x - a.x, p.y - a.y);
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
  t = clamp(t, 0, 1);
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

export function polylineDistance(p: Pt, pts: Pt[]): number {
  if (pts.length === 0) return Infinity;
  if (pts.length === 1) return Math.hypot(p.x - pts[0].x, p.y - pts[0].y);
  let best = Infinity;
  for (let i = 0; i < pts.length - 1; i += 1) {
    best = Math.min(best, distancePointToSegment(p, pts[i], pts[i + 1]));
  }
  return best;
}

/** Convert a world point into the object's unrotated local coordinates (0..width, 0..height). */
export function worldToObjectLocal(obj: BaseObject, p: Pt): Pt {
  const c = objectCenter(obj);
  const r = rotatePoint(p.x, p.y, c.x, c.y, -obj.rotation);
  return { x: r.x - obj.x, y: r.y - obj.y };
}

/** Convert local coordinates (0..width, 0..height) to world space. */
export function objectLocalToWorld(obj: BaseObject, lx: number, ly: number): Pt {
  const c = objectCenter(obj);
  const p = rotatePoint(obj.x + lx, obj.y + ly, c.x, c.y, obj.rotation);
  return p;
}

export function hitTestObject(obj: SketrixObject, pt: Pt, tolerance = 6): boolean {
  const aabb = objectAABB(obj);
  if (!pointInBounds(pt, inflateBounds(aabb, tolerance + 4))) return false;
  if (obj.type === 'stroke') {
    const tol = Math.max(tolerance, obj.style.width / 2 + 2);
    return polylineDistance(pt, obj.points) <= tol;
  }
  if (obj.type === 'connector') {
    const tol = Math.max(tolerance, obj.style.width / 2 + 3);
    return polylineDistance(pt, connectorPolyline(obj)) <= tol;
  }
  const local = worldToObjectLocal(obj, pt);
  return local.x >= -tolerance && local.y >= -tolerance && local.x <= obj.width + tolerance && local.y <= obj.height + tolerance;
}

export function hitTestObjects(objects: SketrixObject[], pt: Pt, tolerance = 6, skipLocked = false): SketrixObject | null {
  for (let i = objects.length - 1; i >= 0; i -= 1) {
    const obj = objects[i];
    if (skipLocked && obj.locked) continue;
    if (hitTestObject(obj, pt, tolerance)) return obj;
  }
  return null;
}

export function pointInPolygon(p: Pt, poly: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const a = poly[i];
    const b = poly[j];
    const intersects = a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y + 1e-12) + a.x;
    if (intersects) inside = !inside;
  }
  return inside;
}

function segmentsIntersect(p1: Pt, p2: Pt, p3: Pt, p4: Pt): boolean {
  const d = (a: Pt, b: Pt, c: Pt) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const d1 = d(p3, p4, p1);
  const d2 = d(p3, p4, p2);
  const d3 = d(p1, p2, p3);
  const d4 = d(p1, p2, p4);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

export function segmentIntersectsRect(a: Pt, b: Pt, rect: Rect): boolean {
  if (pointInBounds(a, rect) || pointInBounds(b, rect)) return true;
  const c: Pt[] = [
    { x: rect.x, y: rect.y },
    { x: rect.x + rect.w, y: rect.y },
    { x: rect.x + rect.w, y: rect.y + rect.h },
    { x: rect.x, y: rect.y + rect.h },
  ];
  for (let i = 0; i < 4; i += 1) {
    if (segmentsIntersect(a, b, c[i], c[(i + 1) % 4])) return true;
  }
  return false;
}

function polylineIntersectsRect(pts: Pt[], rect: Rect): boolean {
  for (let i = 0; i < pts.length; i += 1) {
    if (pointInBounds(pts[i], rect)) return true;
    if (i + 1 < pts.length && segmentIntersectsRect(pts[i], pts[i + 1], rect)) return true;
  }
  return false;
}

export function polylineIntersectsPolygon(pts: Pt[], poly: Pt[]): boolean {
  for (let i = 0; i < pts.length; i += 1) {
    if (pointInPolygon(pts[i], poly)) return true;
    if (i + 1 < pts.length) {
      for (let j = 0; j < poly.length; j += 1) {
        if (segmentsIntersect(pts[i], pts[i + 1], poly[j], poly[(j + 1) % poly.length])) return true;
      }
    }
  }
  return false;
}

export function objectIntersectsRect(obj: SketrixObject, rect: Rect): boolean {
  if (obj.type === 'stroke') {
    if (obj.points.some((p) => pointInBounds(p, rect))) return true;
    return polylineIntersectsRect(obj.points, rect);
  }
  if (obj.type === 'connector') {
    return polylineIntersectsRect(connectorPolyline(obj), rect);
  }
  return boundsIntersect(objectAABB(obj), rect);
}

export function objectIntersectsPolygon(obj: SketrixObject, poly: Pt[]): boolean {
  if (obj.type === 'stroke') {
    if (obj.points.some((p) => pointInPolygon(p, poly))) return true;
    return polylineIntersectsPolygon(obj.points, poly);
  }
  if (obj.type === 'connector') {
    return polylineIntersectsPolygon(connectorPolyline(obj), poly);
  }
  const aabb = objectAABB(obj);
  const corners: Pt[] = [
    { x: aabb.x, y: aabb.y },
    { x: aabb.x + aabb.w, y: aabb.y },
    { x: aabb.x + aabb.w, y: aabb.y + aabb.h },
    { x: aabb.x, y: aabb.y + aabb.h },
  ];
  if (corners.some((c) => pointInPolygon(c, poly))) return true;
  if (poly.some((p) => pointInBounds(p, aabb))) return true;
  for (let i = 0; i < 4; i += 1) {
    if (polylineIntersectsPolygon([corners[i], corners[(i + 1) % 4]], poly)) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------- transforms

export function translateObject<T extends SketrixObject>(obj: T, dx: number, dy: number): T {
  const out = { ...obj, x: obj.x + dx, y: obj.y + dy } as T;
  if (out.type === 'stroke') {
    (out as StrokeObject).points = obj.type === 'stroke' ? obj.points.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy })) : [];
  } else if (out.type === 'connector' && obj.type === 'connector') {
    out.start = { ...obj.start, x: obj.start.x + dx, y: obj.start.y + dy };
    out.end = { ...obj.end, x: obj.end.x + dx, y: obj.end.y + dy };
  }
  return out;
}

export function scaleObject<T extends SketrixObject>(obj: T, sx: number, sy: number, ox: number, oy: number): T {
  const nw = Math.max(1, obj.width * Math.abs(sx));
  const nh = Math.max(1, obj.height * Math.abs(sy));
  const out = { ...obj } as T;
  out.x = ox + (obj.x - ox) * sx;
  out.y = oy + (obj.y - oy) * sy;
  out.width = nw;
  out.height = nh;
  if (out.type === 'stroke' && obj.type === 'stroke') {
    (out as StrokeObject).points = obj.points.map((p) => ({ ...p, x: ox + (p.x - ox) * sx, y: oy + (p.y - oy) * sy }));
    const avg = Math.sqrt(Math.abs(sx * sy));
    (out as StrokeObject).style = { ...obj.style, width: clamp(obj.style.width * avg, 0.5, 240) };
  } else if (out.type === 'connector' && obj.type === 'connector') {
    out.start = { ...obj.start, x: ox + (obj.start.x - ox) * sx, y: oy + (obj.start.y - oy) * sy };
    out.end = { ...obj.end, x: ox + (obj.end.x - ox) * sx, y: oy + (obj.end.y - oy) * sy };
    out.style = { ...obj.style, width: clamp(obj.style.width * Math.sqrt(Math.abs(sx * sy)), 0.5, 80) };
    return syncConnectorBounds(out as ConnectorObject) as T;
  } else if (out.type === 'shape' && obj.type === 'shape' && obj.points) {
    // Freeform points are in local box coordinates: scale them with the box.
    (out as ShapeObject).points = obj.points.map((p) => ({ x: p.x * sx, y: p.y * sy }));
  } else if (out.type === 'text' && obj.type === 'text') {
    // Text boxes reflow: scale the box, not the glyph size.
  }
  return out;
}

export function rotateObjectAround<T extends SketrixObject>(obj: T, deltaDeg: number, cx: number, cy: number): T {
  if (!deltaDeg) return obj;
  const center = objectCenter(obj);
  const newCenter = rotatePoint(center.x, center.y, cx, cy, deltaDeg);
  const out = { ...obj } as T;
  out.x = newCenter.x - obj.width / 2;
  out.y = newCenter.y - obj.height / 2;
  out.rotation = (obj.rotation + deltaDeg) % 360;
  if (out.type === 'stroke' && obj.type === 'stroke') {
    (out as StrokeObject).points = obj.points.map((p) => {
      const r = rotatePoint(p.x, p.y, cx, cy, deltaDeg);
      return { ...p, x: r.x, y: r.y };
    });
  } else if (out.type === 'connector' && obj.type === 'connector') {
    const s = rotatePoint(obj.start.x, obj.start.y, cx, cy, deltaDeg);
    const e = rotatePoint(obj.end.x, obj.end.y, cx, cy, deltaDeg);
    out.start = { ...obj.start, x: s.x, y: s.y };
    out.end = { ...obj.end, x: e.x, y: e.y };
    return syncConnectorBounds(out as ConnectorObject) as T;
  }
  return out;
}

// ---------------------------------------------------------------------------- connectors

export function connectorPolyline(c: Pick<ConnectorObject, 'start' | 'end' | 'routing'>): Pt[] {
  const s = c.start;
  const e = c.end;
  if (c.routing === 'elbow') {
    return [
      { x: s.x, y: s.y },
      { x: e.x, y: s.y },
      { x: e.x, y: e.y },
    ];
  }
  if (c.routing === 'curved') {
    const c1 = { x: s.x + (e.x - s.x) * 0.5, y: s.y };
    const c2 = { x: e.x - (e.x - s.x) * 0.5, y: e.y };
    const pts: Pt[] = [];
    for (let i = 0; i <= 24; i += 1) {
      const t = i / 24;
      const u = 1 - t;
      pts.push({
        x: u * u * u * s.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * e.x,
        y: u * u * u * s.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * e.y,
      });
    }
    return pts;
  }
  return [
    { x: s.x, y: s.y },
    { x: e.x, y: e.y },
  ];
}

export function syncConnectorBounds<T extends ConnectorObject>(c: T): T {
  const pts = connectorPolyline(c);
  const b = boundsFromPoints(pts);
  if (!b) return c;
  return { ...c, x: b.x, y: b.y, width: b.w, height: b.h };
}

const ANCHOR_OFFSETS: Record<AnchorName, [number, number]> = {
  n: [0, -0.5],
  ne: [0.5, -0.5],
  e: [0.5, 0],
  se: [0.5, 0.5],
  s: [0, 0.5],
  sw: [-0.5, 0.5],
  w: [-0.5, 0],
  nw: [-0.5, -0.5],
  center: [0, 0],
};

export const ANCHOR_NAMES: AnchorName[] = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'];

export function getAnchorPoint(obj: BaseObject, anchor: string | null | undefined): Pt {
  const key = (anchor && anchor in ANCHOR_OFFSETS ? anchor : 'center') as AnchorName;
  const [fx, fy] = ANCHOR_OFFSETS[key];
  const c = objectCenter(obj);
  const p = { x: obj.x + obj.width / 2 + fx * obj.width, y: obj.y + obj.height / 2 + fy * obj.height };
  return obj.rotation ? rotatePoint(p.x, p.y, c.x, c.y, obj.rotation) : p;
}

export interface AnchorCandidate {
  objectId: string;
  anchor: AnchorName;
  x: number;
  y: number;
}

export function getAnchorPoints(obj: BaseObject): AnchorCandidate[] {
  return ANCHOR_NAMES.map((anchor) => {
    const p = getAnchorPoint(obj, anchor);
    return { objectId: obj.id, anchor, x: p.x, y: p.y };
  });
}

export function nearestAnchor(objects: SketrixObject[], pt: Pt, maxDist: number, excludeIds: string[] = []): AnchorCandidate | null {
  const exclude = new Set(excludeIds);
  let best: AnchorCandidate | null = null;
  let bestDist = maxDist;
  for (const obj of objects) {
    if (exclude.has(obj.id) || obj.locked) continue;
    const aabb = objectAABB(obj);
    if (pt.x < aabb.x - maxDist || pt.x > aabb.x + aabb.w + maxDist || pt.y < aabb.y - maxDist || pt.y > aabb.y + aabb.h + maxDist) continue;
    for (const cand of getAnchorPoints(obj)) {
      const d = Math.hypot(cand.x - pt.x, cand.y - pt.y);
      if (d < bestDist) {
        bestDist = d;
        best = cand;
      }
    }
  }
  return best;
}

function resolveEnd(end: ConnectorEnd, objects: SketrixObject[]): ConnectorEnd {
  if (!end.objectId) return end;
  const target = objects.find((o) => o.id === end.objectId);
  if (!target) return { ...end, objectId: null };
  const p = getAnchorPoint(target, end.anchor);
  return { ...end, x: p.x, y: p.y };
}

/** Recompute endpoint positions for connectors attached to shapes. Returns the same array when nothing changed. */
export function syncConnectors(objects: SketrixObject[]): SketrixObject[] {
  let changed = false;
  const out = objects.map((obj) => {
    if (obj.type !== 'connector') return obj;
    const start = resolveEnd(obj.start, objects);
    const end = resolveEnd(obj.end, objects);
    if (start.x === obj.start.x && start.y === obj.start.y && end.x === obj.end.x && end.y === obj.end.y && start.objectId === obj.start.objectId && end.objectId === obj.end.objectId) {
      return obj;
    }
    changed = true;
    return syncConnectorBounds({ ...obj, start, end });
  });
  return changed ? out : objects;
}

export function snapValue(v: number, grid: number): number {
  return Math.round(v / grid) * grid;
}

/** Snap a point to nearby object edges/centres (object snapping). */
export function snapPointToObjects(pt: Pt, objects: SketrixObject[], excludeIds: string[], threshold: number): Pt {
  const exclude = new Set(excludeIds);
  let bestDx = threshold + 1;
  let bestDy = threshold + 1;
  let sx = pt.x;
  let sy = pt.y;
  for (const obj of objects) {
    if (exclude.has(obj.id)) continue;
    const b = objectAABB(obj);
    for (const x of [b.x, b.x + b.w / 2, b.x + b.w]) {
      const d = Math.abs(pt.x - x);
      if (d < bestDx) {
        bestDx = d;
        sx = x;
      }
    }
    for (const y of [b.y, b.y + b.h / 2, b.y + b.h]) {
      const d = Math.abs(pt.y - y);
      if (d < bestDy) {
        bestDy = d;
        sy = y;
      }
    }
  }
  return { x: sx, y: sy };
}

// ---------------------------------------------------------------------------- shapes

export function regularPolygon(sides: number, r = 1): Pt[] {
  const pts: Pt[] = [];
  for (let i = 0; i < sides; i += 1) {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / sides;
    pts.push({ x: Math.cos(a) * r, y: Math.sin(a) * r });
  }
  return pts;
}

export function starPoints(tips = 5, outer = 1, inner = 0.42): Pt[] {
  const pts: Pt[] = [];
  for (let i = 0; i < tips * 2; i += 1) {
    const a = -Math.PI / 2 + (i * Math.PI) / tips;
    const r = i % 2 === 0 ? outer : inner;
    pts.push({ x: Math.cos(a) * r, y: Math.sin(a) * r });
  }
  return pts;
}

function normalizeUnit(pts: Pt[], w: number, h: number): Pt[] {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  const sx = maxX - minX > 1e-9 ? w / (maxX - minX) : 0;
  const sy = maxY - minY > 1e-9 ? h / (maxY - minY) : 0;
  return pts.map((p) => ({ x: (p.x - minX) * sx, y: (p.y - minY) * sy }));
}

/** Polygon outline in local coordinates for polygon-like shapes, or null for rect/roundRect/ellipse. */
export function shapePolygon(kind: ShapeKind, w: number, h: number, customPts?: Pt[]): Pt[] | null {
  switch (kind) {
    case 'triangle':
      return [
        { x: w / 2, y: 0 },
        { x: w, y: h },
        { x: 0, y: h },
      ];
    case 'diamond':
    case 'decision':
      return [
        { x: w / 2, y: 0 },
        { x: w, y: h / 2 },
        { x: w / 2, y: h },
        { x: 0, y: h / 2 },
      ];
    case 'pentagon':
      return normalizeUnit(regularPolygon(5), w, h);
    case 'hexagon':
      return normalizeUnit(regularPolygon(6), w, h);
    case 'star':
      return normalizeUnit(starPoints(5, 1, 0.42), w, h);
    case 'parallelogram':
      return [
        { x: w * 0.22, y: 0 },
        { x: w, y: 0 },
        { x: w * 0.78, y: h },
        { x: 0, y: h },
      ];
    case 'trapezoid':
      return [
        { x: w * 0.2, y: 0 },
        { x: w * 0.8, y: 0 },
        { x: w, y: h },
        { x: 0, y: h },
      ];
    case 'arrowRight':
      return [
        { x: 0, y: h * 0.28 },
        { x: w * 0.6, y: h * 0.28 },
        { x: w * 0.6, y: 0 },
        { x: w, y: h * 0.5 },
        { x: w * 0.6, y: h },
        { x: w * 0.6, y: h * 0.72 },
        { x: 0, y: h * 0.72 },
      ];
    case 'arrowLeft':
      return [
        { x: w, y: h * 0.28 },
        { x: w * 0.4, y: h * 0.28 },
        { x: w * 0.4, y: 0 },
        { x: 0, y: h * 0.5 },
        { x: w * 0.4, y: h },
        { x: w * 0.4, y: h * 0.72 },
        { x: w, y: h * 0.72 },
      ];
    case 'arrowUp':
      return [
        { x: w * 0.28, y: h },
        { x: w * 0.28, y: h * 0.4 },
        { x: 0, y: h * 0.4 },
        { x: w * 0.5, y: 0 },
        { x: w, y: h * 0.4 },
        { x: w * 0.72, y: h * 0.4 },
        { x: w * 0.72, y: h },
      ];
    case 'arrowDown':
      return [
        { x: w * 0.28, y: 0 },
        { x: w * 0.28, y: h * 0.6 },
        { x: 0, y: h * 0.6 },
        { x: w * 0.5, y: h },
        { x: w, y: h * 0.6 },
        { x: w * 0.72, y: h * 0.6 },
        { x: w * 0.72, y: 0 },
      ];
    case 'doubleArrow':
      return [
        { x: 0, y: h * 0.5 },
        { x: w * 0.22, y: 0 },
        { x: w * 0.22, y: h * 0.28 },
        { x: w * 0.78, y: h * 0.28 },
        { x: w * 0.78, y: 0 },
        { x: w, y: h * 0.5 },
        { x: w * 0.78, y: h },
        { x: w * 0.78, y: h * 0.72 },
        { x: w * 0.22, y: h * 0.72 },
        { x: w * 0.22, y: h },
      ];
    case 'document':
      return [
        { x: 0, y: 0 },
        { x: w, y: 0 },
        { x: w, y: h * 0.86 },
        { x: w * 0.75, y: h },
        { x: w * 0.5, y: h * 0.86 },
        { x: w * 0.25, y: h },
        { x: 0, y: h * 0.86 },
      ];
    case 'freeform':
      if (customPts && customPts.length >= 3) return customPts.map((p) => ({ x: clamp(p.x, 0, w), y: clamp(p.y, 0, h) }));
      return null;
    default:
      return null;
  }
}

/** Trace a shape path in local coordinates (0..width, 0..height). */
export function traceShapePath(ctx: CanvasRenderingContext2D | Path2D, kind: ShapeKind, w: number, h: number, customPts?: Pt[]): void {
  const begin = (c: CanvasRenderingContext2D | Path2D) => {
    if ('beginPath' in c) (c as CanvasRenderingContext2D).beginPath();
    else (c as Path2D).closePath();
  };
  void begin;
  const poly = shapePolygon(kind, w, h, customPts);
  if (poly) {
    ctx.moveTo(poly[0].x, poly[0].y);
    for (let i = 1; i < poly.length; i += 1) ctx.lineTo(poly[i].x, poly[i].y);
    ctx.closePath();
    return;
  }
  if (kind === 'circle' || kind === 'ellipse' || kind === 'cloud' || kind === 'heart') {
    if (ctx instanceof Path2D) ctx.ellipse(w / 2, h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
    else ctx.ellipse(w / 2, h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
    return;
  }
  if (kind === 'roundRect' || kind === 'terminator' || kind === 'cylinder') {
    const r = kind === 'terminator' ? Math.min(h / 2, w / 2) : kind === 'cylinder' ? Math.min(h * 0.14, w * 0.3) : Math.min(w, h) * 0.16;
    roundRectPath(ctx, 0, 0, w, h, Math.min(r, 24));
    return;
  }
  // Default rectangle (process/rectangle/anything unknown)
  if (ctx instanceof Path2D) ctx.rect(0, 0, w, h);
  else ctx.rect(0, 0, w, h);
}

export function roundRectPath(ctx: CanvasRenderingContext2D | Path2D, x: number, y: number, w: number, h: number, r: number): void {
  const rad = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  if (rad > 0) ctx.arcTo(x + w, y, x + w, y + rad, rad);
  ctx.lineTo(x + w, y + h - rad);
  if (rad > 0) ctx.arcTo(x + w, y + h, x + w - rad, y + h, rad);
  ctx.lineTo(x + rad, y + h);
  if (rad > 0) ctx.arcTo(x, y + h, x, y + h - rad, rad);
  ctx.lineTo(x, y + rad);
  if (rad > 0) ctx.arcTo(x, y, x + rad, y, rad);
  ctx.closePath();
}
