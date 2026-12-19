// Stroke processing: stabilisation, smoothing, simplification, paths and eraser geometry.

import type { SketrixObject, StrokeObject, StrokePoint, StrokeStyle } from '../types';
import { clamp, distancePointToSegment } from './geometry';
import { boundsOfStrokePoints, createId } from '../document-editor/factories';

/** Exponential stabilisation applied while the pointer moves. */
export function stabilizePoint(prev: StrokePoint, next: StrokePoint, stabilization: number): StrokePoint {
  const s = clamp(stabilization, 0, 0.95);
  if (s <= 0.01) return next;
  const k = 1 - s * 0.9;
  return { ...next, x: prev.x + (next.x - prev.x) * k, y: prev.y + (next.y - prev.y) * k };
}

/** Light moving-average smoothing that preserves endpoints. */
export function smoothPoints(points: StrokePoint[], smoothing: number): StrokePoint[] {
  if (points.length < 3 || smoothing <= 0.01) return points;
  const k = clamp(smoothing, 0, 1) * 0.45;
  const out: StrokePoint[] = [points[0]];
  for (let i = 1; i < points.length - 1; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    const c = points[i + 1];
    out.push({ ...b, x: b.x * (1 - k) + ((a.x + c.x) / 2) * k, y: b.y * (1 - k) + ((a.y + c.y) / 2) * k });
  }
  out.push(points[points.length - 1]);
  return out;
}

function perpendicularDistance(p: StrokePoint, a: StrokePoint, b: StrokePoint): number {
  return distancePointToSegment(p, a, b);
}

/** Ramer-Douglas-Peucker simplification for display of very long strokes. */
export function simplifyPoints(points: StrokePoint[], epsilon: number): StrokePoint[] {
  if (points.length < 3 || epsilon <= 0) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length > 0) {
    const [start, end] = stack.pop()!;
    if (end <= start + 1) continue;
    let maxDist = 0;
    let index = start;
    for (let i = start + 1; i < end; i += 1) {
      const d = perpendicularDistance(points[i], points[start], points[end]);
      if (d > maxDist) {
        maxDist = d;
        index = i;
      }
    }
    if (maxDist > epsilon) {
      keep[index] = 1;
      stack.push([start, index], [index, end]);
    }
  }
  return points.filter((_, i) => keep[i] === 1);
}

export function decimateForDisplay(points: StrokePoint[]): StrokePoint[] {
  if (points.length <= 1200) return points;
  return simplifyPoints(points, 0.35);
}

/** Build a smooth quadratic path for a constant-width pen. */
export function buildSmoothPath(points: StrokePoint[], smoothing = 0.5): Path2D {
  const path = new Path2D();
  if (points.length === 0) return path;
  path.moveTo(points[0].x, points[0].y);
  if (points.length === 1) {
    path.lineTo(points[0].x + 0.01, points[0].y + 0.01);
    return path;
  }
  if (smoothing <= 0.05 || points.length === 2) {
    for (let i = 1; i < points.length; i += 1) path.lineTo(points[i].x, points[i].y);
    return path;
  }
  for (let i = 1; i < points.length - 1; i += 1) {
    const mx = (points[i].x + points[i + 1].x) / 2;
    const my = (points[i].y + points[i + 1].y) / 2;
    path.quadraticCurveTo(points[i].x, points[i].y, mx, my);
  }
  const last = points[points.length - 1];
  path.lineTo(last.x, last.y);
  return path;
}

export type WidthFn = (index: number, total: number, prev: StrokePoint | null, next: StrokePoint | null) => number;

/** Pressure-aware width for variable-width tools (fountain, brush, calligraphy). */
export function variableWidthFn(style: StrokeStyle, baseWidth: number): WidthFn {
  const base = baseWidth;
  return (index, total, prev, next) => {
    const p = clamp(prev?.p ?? 0.5, 0.05, 1);
    let w: number;
    switch (style.tool) {
      case 'fountain': {
        w = base * (0.24 + 1.05 * Math.pow(p, 1.25));
        break;
      }
      case 'brush': {
        w = base * (0.32 + 1.35 * p);
        break;
      }
      case 'calligraphy': {
        const a = prev && next ? Math.atan2(next.y - prev.y, next.x - prev.x) : 0;
        const nib = ((style.nibAngle ?? 38) * Math.PI) / 180;
        w = base * (0.32 + 0.95 * Math.abs(Math.sin(nib - a - Math.PI / 2)) + 0.12);
        break;
      }
      default:
        w = base * (0.65 + 0.6 * p);
    }
    if (style.taper || style.tool === 'fountain' || style.tool === 'brush') {
      const edge = Math.min(index, total - 1 - index);
      const taperLen = Math.min(6, Math.floor(total / 4));
      if (taperLen > 0 && edge < taperLen) {
        w *= 0.35 + 0.65 * (edge / taperLen);
      }
    }
    return Math.max(0.4, w);
  };
}

/** Build a filled ribbon polygon for variable-width strokes. */
export function buildRibbonPath(points: StrokePoint[], widthFn: WidthFn): Path2D {
  const path = new Path2D();
  const total = points.length;
  if (total === 0) return path;
  if (total === 1) {
    const w = widthFn(0, 1, points[0], null);
    path.arc(points[0].x, points[0].y, w / 2, 0, Math.PI * 2);
    return path;
  }
  const left: { x: number; y: number }[] = [];
  const right: { x: number; y: number }[] = [];
  for (let i = 0; i < total; i += 1) {
    const prev = i > 0 ? points[i - 1] : points[i];
    const next = i < total - 1 ? points[i + 1] : points[i];
    let dx = next.x - prev.x;
    let dy = next.y - prev.y;
    const len = Math.hypot(dx, dy) || 1;
    dx /= len;
    dy /= len;
    const nx = -dy;
    const ny = dx;
    const w = widthFn(i, total, points[i], next) / 2;
    left.push({ x: points[i].x + nx * w, y: points[i].y + ny * w });
    right.push({ x: points[i].x - nx * w, y: points[i].y - ny * w });
  }
  path.moveTo(left[0].x, left[0].y);
  for (let i = 1; i < total; i += 1) path.lineTo(left[i].x, left[i].y);
  // Round cap at the end.
  const endW = widthFn(total - 1, total, points[total - 1], null);
  path.arc(points[total - 1].x, points[total - 1].y, Math.max(0.3, endW / 2), Math.atan2(left[total - 1].y - points[total - 1].y, left[total - 1].x - points[total - 1].x), Math.atan2(right[total - 1].y - points[total - 1].y, right[total - 1].x - points[total - 1].x), true);
  for (let i = total - 1; i >= 0; i -= 1) path.lineTo(right[i].x, right[i].y);
  const startW = widthFn(0, total, points[0], null);
  path.arc(points[0].x, points[0].y, Math.max(0.3, startW / 2), Math.atan2(right[0].y - points[0].y, right[0].x - points[0].x), Math.atan2(left[0].y - points[0].y, left[0].x - points[0].x), true);
  path.closePath();
  return path;
}

// ---------------------------------------------------------------------------- erasers

/** Remove points inside a circle from a stroke, splitting it into surviving fragments. */
export function eraseStrokeInCircle(stroke: StrokeObject, cx: number, cy: number, radius: number, layerId: string): StrokeObject[] {
  const r = radius + stroke.style.width / 2;
  const pts = stroke.points;
  if (pts.length === 0) return [stroke];
  // Quick reject with bounds.
  if (cx + r < stroke.x || cx - r > stroke.x + stroke.width || cy + r < stroke.y || cy - r > stroke.y + stroke.height) {
    return [stroke];
  }
  const keep = pts.map((p) => Math.hypot(p.x - cx, p.y - cy) > r);
  if (keep.every(Boolean)) return [stroke];
  if (keep.every((k) => !k)) return [];
  const fragments: StrokePoint[][] = [];
  let current: StrokePoint[] = [];
  for (let i = 0; i < pts.length; i += 1) {
    if (keep[i]) {
      current.push(pts[i]);
    } else if (current.length > 0) {
      if (current.length >= 2) fragments.push(current);
      current = [];
    }
  }
  if (current.length >= 2) fragments.push(current);
  if (fragments.length === 0) return [];
  return fragments.map((fragment, index) => {
    const b = boundsOfStrokePoints(fragment);
    return {
      ...stroke,
      id: index === 0 ? stroke.id : createId('stroke'),
      layerId: stroke.layerId || layerId,
      x: b.x,
      y: b.y,
      width: b.width,
      height: b.height,
      points: fragment,
    };
  });
}

export function strokeTouchesCircle(stroke: StrokeObject, cx: number, cy: number, radius: number): boolean {
  const r = radius + stroke.style.width / 2;
  const pts = stroke.points;
  if (pts.length === 0) return false;
  for (let i = 0; i < pts.length; i += 1) {
    if (Math.hypot(pts[i].x - cx, pts[i].y - cy) <= r) return true;
    if (i + 1 < pts.length && distancePointToSegment({ x: cx, y: cy }, pts[i], pts[i + 1]) <= r) return true;
  }
  return false;
}

/** Pixel-eraser pass over a list of objects. */
export function erasePixelsFromObjects(objects: SketrixObject[], cx: number, cy: number, radius: number, layerId: string, lockedLayers: Set<string>): SketrixObject[] {
  const out: SketrixObject[] = [];
  for (const obj of objects) {
    if (obj.type !== 'stroke' || obj.locked || lockedLayers.has(obj.layerId)) {
      out.push(obj);
      continue;
    }
    const fragments = eraseStrokeInCircle(obj, cx, cy, radius, layerId);
    out.push(...fragments);
  }
  return out;
}
