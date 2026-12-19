//! Geometry and stroke processing used by the Rust core (exports, importers, tests).

use serde::{Deserialize, Serialize};
use std::f64::consts::PI;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
pub struct Point {
    pub x: f64,
    pub y: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub p: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub t: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tx: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ty: Option<f64>,
}

impl Point {
    pub fn new(x: f64, y: f64) -> Self {
        Point { x, y, p: None, t: None, tx: None, ty: None }
    }
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Rect {
    pub fn new(x: f64, y: f64, w: f64, h: f64) -> Self {
        Rect { x, y, w, h }
    }

    pub fn from_bounds(min_x: f64, min_y: f64, max_x: f64, max_y: f64) -> Self {
        Rect { x: min_x, y: min_y, w: (max_x - min_x).max(0.0), h: (max_y - min_y).max(0.0) }
    }

    pub fn from_points(points: &[Point]) -> Option<Rect> {
        if points.is_empty() {
            return None;
        }
        let mut min_x = f64::MAX;
        let mut min_y = f64::MAX;
        let mut max_x = f64::MIN;
        let mut max_y = f64::MIN;
        for p in points {
            min_x = min_x.min(p.x);
            min_y = min_y.min(p.y);
            max_x = max_x.max(p.x);
            max_y = max_y.max(p.y);
        }
        Some(Rect::from_bounds(min_x, min_y, max_x, max_y))
    }

    pub fn right(&self) -> f64 {
        self.x + self.w
    }
    pub fn bottom(&self) -> f64 {
        self.y + self.h
    }
    pub fn center(&self) -> Point {
        Point::new(self.x + self.w / 2.0, self.y + self.h / 2.0)
    }
    pub fn expand(&self, margin: f64) -> Rect {
        Rect::new(self.x - margin, self.y - margin, self.w + margin * 2.0, self.h + margin * 2.0)
    }
    pub fn union(&self, other: &Rect) -> Rect {
        let min_x = self.x.min(other.x);
        let min_y = self.y.min(other.y);
        let max_x = self.right().max(other.right());
        let max_y = self.bottom().max(other.bottom());
        Rect::from_bounds(min_x, min_y, max_x, max_y)
    }
    pub fn contains(&self, p: &Point) -> bool {
        p.x >= self.x && p.y >= self.y && p.x <= self.right() && p.y <= self.bottom()
    }
    pub fn intersects(&self, other: &Rect) -> bool {
        self.x <= other.right() && self.right() >= other.x && self.y <= other.bottom() && self.bottom() >= other.y
    }
}

pub fn distance(a: &Point, b: &Point) -> f64 {
    let dx = a.x - b.x;
    let dy = a.y - b.y;
    (dx * dx + dy * dy).sqrt()
}

pub fn path_length(points: &[Point]) -> f64 {
    points.windows(2).map(|w| distance(&w[0], &w[1])).sum()
}

fn perpendicular_distance(p: &Point, a: &Point, b: &Point) -> f64 {
    let dx = b.x - a.x;
    let dy = b.y - a.y;
    let len_sq = dx * dx + dy * dy;
    if len_sq < 1e-12 {
        return distance(p, a);
    }
    let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len_sq;
    let t = t.clamp(0.0, 1.0);
    let px = a.x + t * dx;
    let py = a.y + t * dy;
    ((p.x - px).powi(2) + (p.y - py).powi(2)).sqrt()
}

/// Ramer-Douglas-Peucker simplification. Keeps first and last point.
pub fn simplify_rdp(points: &[Point], epsilon: f64) -> Vec<Point> {
    if points.len() < 3 || epsilon <= 0.0 {
        return points.to_vec();
    }
    let mut keep = vec![false; points.len()];
    keep[0] = true;
    keep[points.len() - 1] = true;
    let mut stack = vec![(0usize, points.len() - 1)];
    while let Some((start, end)) = stack.pop() {
        if end <= start + 1 {
            continue;
        }
        let mut max_dist = 0.0;
        let mut index = start;
        for i in (start + 1)..end {
            let d = perpendicular_distance(&points[i], &points[start], &points[end]);
            if d > max_dist {
                max_dist = d;
                index = i;
            }
        }
        if max_dist > epsilon {
            keep[index] = true;
            stack.push((start, index));
            stack.push((index, end));
        }
    }
    points
        .iter()
        .enumerate()
        .filter(|(i, _)| keep[*i])
        .map(|(_, p)| p.clone())
        .collect()
}

/// Remove duplicate/near-duplicate consecutive points.
pub fn dedupe_points(points: &[Point], min_distance: f64) -> Vec<Point> {
    let mut out: Vec<Point> = Vec::with_capacity(points.len());
    for p in points {
        match out.last() {
            Some(last) if distance(last, p) < min_distance => {}
            _ => out.push(p.clone()),
        }
    }
    out
}

/// Catmull-Rom spline sampling for smooth connector curves and exports.
pub fn catmull_rom(points: &[Point], samples_per_segment: usize) -> Vec<Point> {
    if points.len() < 3 {
        return points.to_vec();
    }
    let samples = samples_per_segment.max(2);
    let mut out = Vec::new();
    let n = points.len();
    for i in 0..n - 1 {
        let p0 = &points[i.saturating_sub(1)];
        let p1 = &points[i];
        let p2 = &points[i + 1];
        let p3 = &points[(i + 2).min(n - 1)];
        for s in 0..samples {
            let t = s as f64 / samples as f64;
            let t2 = t * t;
            let t3 = t2 * t;
            let x = 0.5 * ((2.0 * p1.x) + (-p0.x + p2.x) * t + (2.0 * p0.x - 5.0 * p1.x + 4.0 * p2.x - p3.x) * t2 + (-p0.x + 3.0 * p1.x - 3.0 * p2.x + p3.x) * t3);
            let y = 0.5 * ((2.0 * p1.y) + (-p0.y + p2.y) * t + (2.0 * p0.y - 5.0 * p1.y + 4.0 * p2.y - p3.y) * t2 + (-p0.y + 3.0 * p1.y - 3.0 * p2.y + p3.y) * t3);
            out.push(Point::new(x, y));
        }
    }
    out.push(points[n - 1].clone());
    out
}

pub fn rotate_point(pt: &Point, center: &Point, angle_deg: f64) -> Point {
    let rad = angle_deg * PI / 180.0;
    let (sin, cos) = rad.sin_cos();
    let dx = pt.x - center.x;
    let dy = pt.y - center.y;
    Point::new(center.x + dx * cos - dy * sin, center.y + dx * sin + dy * cos)
}

/// Axis-aligned bounding box of a possibly rotated rectangle.
pub fn rotated_aabb(x: f64, y: f64, w: f64, h: f64, rotation_deg: f64) -> Rect {
    if rotation_deg.abs() < 1e-6 {
        return Rect::new(x, y, w.abs(), h.abs());
    }
    let center = Point::new(x + w / 2.0, y + h / 2.0);
    let corners = [
        Point::new(x, y),
        Point::new(x + w, y),
        Point::new(x + w, y + h),
        Point::new(x, y + h),
    ];
    let rotated: Vec<Point> = corners.iter().map(|c| rotate_point(c, &center, rotation_deg)).collect();
    Rect::from_points(&rotated).unwrap_or(Rect::new(x, y, w, h))
}

pub fn point_in_polygon(pt: &Point, poly: &[Point]) -> bool {
    if poly.len() < 3 {
        return false;
    }
    let mut inside = false;
    let mut j = poly.len() - 1;
    for i in 0..poly.len() {
        let a = &poly[i];
        let b = &poly[j];
        let intersects = ((a.y > pt.y) != (b.y > pt.y))
            && (pt.x < (b.x - a.x) * (pt.y - a.y) / ((b.y - a.y) + f64::EPSILON) + a.x);
        if intersects {
            inside = !inside;
        }
        j = i;
    }
    inside
}

fn seg_intersect(p1: &Point, p2: &Point, p3: &Point, p4: &Point) -> bool {
    let d = |a: &Point, b: &Point, c: &Point| (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    let d1 = d(p3, p4, p1);
    let d2 = d(p3, p4, p2);
    let d3 = d(p1, p2, p3);
    let d4 = d(p1, p2, p4);
    ((d1 > 0.0 && d2 < 0.0) || (d1 < 0.0 && d2 > 0.0)) && ((d3 > 0.0 && d4 < 0.0) || (d3 < 0.0 && d4 > 0.0))
}

pub fn segment_intersects_rect(a: &Point, b: &Point, rect: &Rect) -> bool {
    if rect.contains(a) || rect.contains(b) {
        return true;
    }
    let corners = [
        Point::new(rect.x, rect.y),
        Point::new(rect.right(), rect.y),
        Point::new(rect.right(), rect.bottom()),
        Point::new(rect.x, rect.bottom()),
    ];
    for i in 0..4 {
        if seg_intersect(a, b, &corners[i], &corners[(i + 1) % 4]) {
            return true;
        }
    }
    false
}

/// True when a polyline touches a rectangle.
pub fn polyline_intersects_rect(points: &[Point], rect: &Rect) -> bool {
    if points.iter().any(|p| rect.contains(p)) {
        return true;
    }
    points.windows(2).any(|w| segment_intersects_rect(&w[0], &w[1], rect))
}

pub fn polygon_intersects_rect(poly: &[Point], rect: &Rect) -> bool {
    if poly.iter().any(|p| rect.contains(p)) {
        return true;
    }
    let corners = [
        Point::new(rect.x, rect.y),
        Point::new(rect.right(), rect.y),
        Point::new(rect.right(), rect.bottom()),
        Point::new(rect.x, rect.bottom()),
    ];
    if corners.iter().any(|c| point_in_polygon(c, poly)) {
        return true;
    }
    polyline_intersects_rect(poly, rect)
}

/// Vertices of a regular star.
pub fn star_points(cx: f64, cy: f64, outer_r: f64, inner_r: f64, tips: usize) -> Vec<Point> {
    let tips = tips.max(3);
    let mut pts = Vec::with_capacity(tips * 2);
    for i in 0..tips * 2 {
        let angle = -PI / 2.0 + (i as f64) * PI / (tips as f64);
        let r = if i % 2 == 0 { outer_r } else { inner_r };
        pts.push(Point::new(cx + r * angle.cos(), cy + r * angle.sin()));
    }
    pts
}

/// Vertices of a regular polygon centered at (cx, cy), first vertex pointing up.
pub fn regular_polygon(cx: f64, cy: f64, r: f64, sides: usize, rotation_deg: f64) -> Vec<Point> {
    let sides = sides.max(3);
    let rot = rotation_deg * PI / 180.0 - PI / 2.0;
    (0..sides)
        .map(|i| {
            let a = rot + (i as f64) * 2.0 * PI / (sides as f64);
            Point::new(cx + r * a.cos(), cy + r * a.sin())
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bounds_from_points() {
        let pts = vec![Point::new(10.0, 5.0), Point::new(-2.0, 20.0), Point::new(4.0, 3.0)];
        let r = Rect::from_points(&pts).unwrap();
        assert_eq!((r.x, r.y, r.w, r.h), (-2.0, 3.0, 12.0, 17.0));
        assert!(r.contains(&Point::new(0.0, 10.0)));
        assert!(!r.contains(&Point::new(11.0, 10.0)));
    }

    #[test]
    fn rdp_removes_collinear_points() {
        let pts: Vec<Point> = (0..=10).map(|i| Point::new(i as f64, 0.0)).collect();
        let out = simplify_rdp(&pts, 0.5);
        assert_eq!(out.len(), 2);
        assert_eq!((out[0].x, out[1].x), (0.0, 10.0));
    }

    #[test]
    fn rdp_keeps_corners() {
        let pts = vec![
            Point::new(0.0, 0.0),
            Point::new(5.0, 0.05),
            Point::new(10.0, 0.0),
            Point::new(10.0, 10.0),
        ];
        let out = simplify_rdp(&pts, 1.0);
        assert_eq!(out.len(), 3);
        assert_eq!(out[2], Point::new(10.0, 10.0));
    }

    #[test]
    fn rotation_and_aabb() {
        let c = Point::new(0.0, 0.0);
        let r = rotate_point(&Point::new(10.0, 0.0), &c, 90.0);
        assert!((r.x).abs() < 1e-9 && (r.y - 10.0).abs() < 1e-9);
        let box_ = rotated_aabb(0.0, 0.0, 10.0, 20.0, 90.0);
        assert!((box_.w - 20.0).abs() < 1e-6 && (box_.h - 10.0).abs() < 1e-6);
        assert!((box_.x + 5.0).abs() < 1e-6 && (box_.y - 5.0).abs() < 1e-6);
    }

    #[test]
    fn polygon_hit_testing() {
        let square = vec![Point::new(0.0, 0.0), Point::new(10.0, 0.0), Point::new(10.0, 10.0), Point::new(0.0, 10.0)];
        assert!(point_in_polygon(&Point::new(5.0, 5.0), &square));
        assert!(!point_in_polygon(&Point::new(15.0, 5.0), &square));
        assert!(polygon_intersects_rect(&square, &Rect::new(8.0, 8.0, 5.0, 5.0)));
        assert!(!polygon_intersects_rect(&square, &Rect::new(20.0, 20.0, 5.0, 5.0)));
    }

    #[test]
    fn spline_and_shapes() {
        let pts = vec![Point::new(0.0, 0.0), Point::new(10.0, 10.0), Point::new(20.0, 0.0)];
        let curve = catmull_rom(&pts, 6);
        assert_eq!(curve.len(), 13);
        assert_eq!(curve.first().unwrap(), &pts[0]);
        assert_eq!(curve.last().unwrap(), &pts[2]);
        let star = star_points(0.0, 0.0, 10.0, 4.0, 5);
        assert_eq!(star.len(), 10);
        let hexagon = regular_polygon(0.0, 0.0, 5.0, 6, 0.0);
        assert_eq!(hexagon.len(), 6);
    }
}
