// Rough freehand shape recognition: converts a raw stroke into an editable shape.

import type { ShapeKind, StrokePoint } from '../types';
import { simplifyPoints } from './strokes';
import { boundsFromPoints, distancePointToSegment } from './geometry';

export type RecognizedShape =
  | { kind: 'shape'; shape: ShapeKind; x: number; y: number; width: number; height: number }
  | { kind: 'line'; x1: number; y1: number; x2: number; y2: number };

function pathLength(points: StrokePoint[]): number {
  let len = 0;
  for (let i = 1; i < points.length; i += 1) len += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  return len;
}

function dedupe(points: StrokePoint[], minDist: number): StrokePoint[] {
  const out: StrokePoint[] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) >= minDist) out.push(p);
  }
  return out;
}

function nearAxisAlignedRect(verts: { x: number; y: number }[]): boolean {
  if (verts.length !== 4) return false;
  for (let i = 0; i < 4; i += 1) {
    const a = verts[i];
    const b = verts[(i + 1) % 4];
    const angle = Math.abs((Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI) % 180;
    const horiz = Math.min(angle, 180 - angle) < 22;
    const vert = Math.abs(angle - 90) < 22;
    if (!horiz && !vert) return false;
  }
  return true;
}

function nearDiamond(verts: { x: number; y: number }[], w: number, h: number): boolean {
  if (verts.length !== 4) return false;
  const cx = verts.reduce((s, v) => s + v.x, 0) / 4;
  const cy = verts.reduce((s, v) => s + v.y, 0) / 4;
  // Each vertex should sit near the middle of a bounding-box side.
  return verts.every((v) => {
    const nearVerticalAxis = Math.abs(v.x - cx) < w * 0.22;
    const nearHorizontalAxis = Math.abs(v.y - cy) < h * 0.22;
    return nearVerticalAxis !== nearHorizontalAxis;
  });
}

function ellipseFit(points: { x: number; y: number }[], x: number, y: number, w: number, h: number): boolean {
  const cx = x + w / 2;
  const cy = y + h / 2;
  const rx = Math.max(1, w / 2);
  const ry = Math.max(1, h / 2);
  const radii: number[] = [];
  for (const p of points) {
    radii.push(Math.sqrt(((p.x - cx) / rx) ** 2 + ((p.y - cy) / ry) ** 2));
  }
  const mean = radii.reduce((s, r) => s + r, 0) / radii.length;
  if (mean < 0.82 || mean > 1.22) return false;
  const variance = radii.reduce((s, r) => s + (r - mean) ** 2, 0) / radii.length;
  return Math.sqrt(variance) < 0.12;
}

/** Try to recognise a stroke as a clean geometry primitive. Returns null when it does not fit. */
export function recognizeShape(rawPoints: StrokePoint[]): RecognizedShape | null {
  const points = dedupe(rawPoints, 1.5);
  if (points.length < 3) return null;
  const b = boundsFromPoints(points);
  if (!b) return null;
  const diag = Math.hypot(b.w, b.h);
  if (diag < 24) return null;

  const length = pathLength(points);
  const first = points[0];
  const last = points[points.length - 1];
  const gap = Math.hypot(last.x - first.x, last.y - first.y);
  const closed = gap < Math.max(14, diag * 0.2) || gap < length * 0.12;

  const simplified = simplifyPoints(points, Math.max(3, diag * 0.035));

  if (!closed) {
    // Straightness test: maximum perpendicular deviation from the chord.
    const chord = Math.hypot(last.x - first.x, last.y - first.y);
    if (chord < 16) return null;
    let maxDev = 0;
    for (const p of points) maxDev = Math.max(maxDev, distancePointToSegment(p, first, last));
    if (maxDev / chord < 0.075) {
      return { kind: 'line', x1: first.x, y1: first.y, x2: last.x, y2: last.y };
    }
    void simplified;
    return null;
  }

  // Closed shape.
  let verts = simplified.map((p) => ({ x: p.x, y: p.y }));
  if (verts.length > 3 && Math.hypot(verts[0].x - verts[verts.length - 1].x, verts[0].y - verts[verts.length - 1].y) < Math.max(8, diag * 0.08)) {
    verts = verts.slice(0, -1);
  }

  if (verts.length === 3) {
    return { kind: 'shape', shape: 'triangle', x: b.x, y: b.y, width: b.w, height: b.h };
  }
  if (verts.length === 4) {
    if (nearAxisAlignedRect(verts)) {
      return { kind: 'shape', shape: 'rectangle', x: b.x, y: b.y, width: b.w, height: b.h };
    }
    if (nearDiamond(verts, b.w, b.h)) {
      return { kind: 'shape', shape: 'diamond', x: b.x, y: b.y, width: b.w, height: b.h };
    }
  }
  if (ellipseFit(points, b.x, b.y, b.w, b.h)) {
    const round = Math.abs(b.w - b.h) / Math.max(b.w, b.h) < 0.14;
    return { kind: 'shape', shape: round ? 'circle' : 'ellipse', x: b.x, y: b.y, width: b.w, height: b.h };
  }
  if (verts.length === 5) {
    // Regular-ish pentagon: every vertex roughly on the bounding ellipse.
    if (ellipseFit(verts, b.x, b.y, b.w, b.h)) {
      return { kind: 'shape', shape: 'pentagon', x: b.x, y: b.y, width: b.w, height: b.h };
    }
  }
  if (verts.length === 6 && ellipseFit(verts, b.x, b.y, b.w, b.h)) {
    return { kind: 'shape', shape: 'hexagon', x: b.x, y: b.y, width: b.w, height: b.h };
  }
  if (nearAxisAlignedRect(verts.slice(0, 4)) && verts.length === 4) {
    return { kind: 'shape', shape: 'rectangle', x: b.x, y: b.y, width: b.w, height: b.h };
  }
  return null;
}
