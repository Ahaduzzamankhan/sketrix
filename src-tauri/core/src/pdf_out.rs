//! Rust PDF exporter built on `lopdf`.
//!
//! Pages are true vector PDF pages: text uses the standard Helvetica family, shapes
//! and ink strokes are vector paths, images are embedded Flate-compressed RGB
//! XObjects, and PDF-annotation pages place the rasterized source page underneath
//! the vector annotations.

use crate::error::{CoreError, CoreResult};
use crate::export::*;
use crate::fsutil::read_data_url;
use flate2::write::ZlibEncoder;
use flate2::Compression;
use lopdf::{dictionary, Dictionary, Document, Object, ObjectId, Stream};
use serde_json::Value;
use std::io::Write;
use std::path::Path;

struct PdfBuilder<'a> {
    doc: Document,
    req: &'a ExportRequest,
    page_h_pt: f64,
    xobjects: Vec<(String, ObjectId)>,
    gs: Vec<(String, f64)>,
    next_image: usize,
    warnings: Vec<String>,
}

fn ops(c: &mut Vec<u8>, text: &str) {
    c.extend_from_slice(text.as_bytes());
}

fn fill_color(c: &mut Vec<u8>, hex: &str) {
    let (r, g, b) = hex_to_rgb(hex);
    ops(c, &format!("{r:.4} {g:.4} {b:.4} rg\n"));
}

fn stroke_color(c: &mut Vec<u8>, hex: &str) {
    let (r, g, b) = hex_to_rgb(hex);
    ops(c, &format!("{r:.4} {g:.4} {b:.4} RG\n"));
}

fn use_gs(c: &mut Vec<u8>, name: &Option<String>) {
    if let Some(n) = name {
        ops(c, &format!("/{n} gs\n"));
    }
}

fn line_style(c: &mut Vec<u8>, width_pt: f64, dash: &str) {
    let w = width_pt.max(0.1);
    ops(c, &format!("{w:.2} w 1 J 1 j\n"));
    match dash {
        "dashed" => ops(c, &format!("[{:.2} {:.2}] 0 d\n", w * 3.0 + 1.0, w * 2.0 + 1.0)),
        "dotted" => ops(c, &format!("[{:.2} {:.2}] 0 d\n", w, w * 1.8 + 0.6)),
        _ => ops(c, "[] 0 d\n"),
    }
}

/// Map a Unicode string into WinAnsi-compatible PDF literal-string bytes (escaping delimiters).
fn winansi(text: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(text.len() + 4);
    for ch in text.chars() {
        match ch {
            '\n' | '\r' | '\t' => out.push(b' '),
            '\\' => out.extend_from_slice(b"\\\\"),
            '(' => out.extend_from_slice(b"\\("),
            ')' => out.extend_from_slice(b"\\)"),
            '’' => out.push(0x92),
            '‘' => out.push(0x91),
            '“' => out.push(0x93),
            '”' => out.push(0x94),
            '–' => out.push(0x96),
            '—' => out.push(0x97),
            '•' => out.push(0x95),
            '…' => out.push(0x85),
            '€' => out.push(0x80),
            c if (c as u32) >= 0x20 && (c as u32) <= 0x7E => out.push(c as u8),
            c if (c as u32) >= 0xA0 && (c as u32) <= 0xFF => out.push(c as u32 as u8),
            _ => out.push(b'?'),
        }
    }
    out
}

fn font_name(bold: bool, italic: bool) -> &'static str {
    match (bold, italic) {
        (true, true) => "F4",
        (true, false) => "F2",
        (false, true) => "F3",
        (false, false) => "F1",
    }
}

/// Apply the rotation frame for an object. Local coordinates are (px - x) * K, -(py - y) * K.
fn begin_frame(c: &mut Vec<u8>, obj: &Value, page_h_pt: f64) {
    let (x, y, w, h) = bounds_of(obj);
    let rot = f(obj, "rotation", 0.0).to_radians();
    let (sin, cos) = rot.sin_cos();
    let k = PX_TO_PT;
    let cx = x + w / 2.0;
    let cy = y + h / 2.0;
    let dx = (x - cx) * k;
    let dy = -(y - cy) * k;
    let e = cx * k + dx * cos + dy * sin;
    let fpos = (page_h_pt - cy * k) - dx * sin + dy * cos;
    ops(c, &format!("q {cos:.5} {:.5} {sin:.5} {cos:.5} {e:.3} {fpos:.3} cm\n", -sin));
}

fn end_frame(c: &mut Vec<u8>) {
    ops(c, "Q\n");
}

fn local_polyline(c: &mut Vec<u8>, pts: &[(f64, f64)], close: bool) {
    if pts.is_empty() {
        return;
    }
    let k = PX_TO_PT;
    for (i, (px, py)) in pts.iter().enumerate() {
        ops(c, &format!("{:.2} {:.2} {}\n", px * k, -py * k, if i == 0 { "m" } else { "l" }));
    }
    if close {
        ops(c, "h\n");
    }
}

fn round_rect_path(c: &mut Vec<u8>, x: f64, y_top: f64, w: f64, h: f64, r: f64) {
    let r = r.min(w / 2.0).min(h / 2.0).max(0.0);
    let k = 0.5523 * r;
    ops(c, &format!("{:.2} {:.2} m\n", x + r, y_top));
    ops(c, &format!("{:.2} {:.2} l\n", x + w - r, y_top));
    ops(c, &format!("{:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c\n", x + w - r + k, y_top, x + w, y_top - r + k, x + w, y_top - r));
    ops(c, &format!("{:.2} {:.2} l\n", x + w, y_top - h + r));
    ops(c, &format!("{:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c\n", x + w, y_top - h + r - k, x + w - r + k, y_top - h, x + w - r, y_top - h));
    ops(c, &format!("{:.2} {:.2} l\n", x + r, y_top - h));
    ops(c, &format!("{:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c\n", x + r - k, y_top - h, x, y_top - h + r - k, x, y_top - h + r));
    ops(c, &format!("{:.2} {:.2} l\n", x, y_top - r));
    ops(c, &format!("{:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c\n", x, y_top - r + k, x + r - k, y_top, x + r, y_top));
    ops(c, "h\n");
}

fn ellipse_path(c: &mut Vec<u8>, cx: f64, cy: f64, rx: f64, ry: f64) {
    let kx = 0.5523 * rx;
    let ky = 0.5523 * ry;
    ops(c, &format!("{:.2} {:.2} m\n", cx + rx, cy));
    ops(c, &format!("{:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c\n", cx + rx, cy - ky, cx + kx, cy - ry, cx, cy - ry));
    ops(c, &format!("{:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c\n", cx - kx, cy - ry, cx - rx, cy - ky, cx - rx, cy));
    ops(c, &format!("{:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c\n", cx - rx, cy + ky, cx - kx, cy + ry, cx, cy + ry));
    ops(c, &format!("{:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c\n", cx + kx, cy + ry, cx + rx, cy + ky, cx + rx, cy));
    ops(c, "h\n");
}

/// Write a shape path in object-local pixel coordinates (origin top-left).
fn write_geom_path(c: &mut Vec<u8>, geom: &Geometry, w: f64, h: f64) {
    let k = PX_TO_PT;
    let wk = w * k;
    let hk = h * k;
    match geom {
        Geometry::Rect => ops(c, &format!("0 {:.2} {:.2} {:.2} re\n", -hk, wk, hk)),
        Geometry::RoundRect(r) => round_rect_path(c, 0.0, 0.0, wk, hk, r * k),
        Geometry::Ellipse => ellipse_path(c, wk / 2.0, -hk / 2.0, wk / 2.0, hk / 2.0),
        Geometry::Polygon(pts) => local_polyline(c, pts, true),
    }
}

fn emit_lines(c: &mut Vec<u8>, lines: &[TextLine], box_w: f64, padding: f64, offset_y: f64, d: &TextDefaults) {
    let k = PX_TO_PT;
    let content_w = (box_w - padding * 2.0).max(0.0);
    for line in lines {
        let mut x_px = padding
            + match line.align.as_str() {
                "center" => ((content_w - line.width) / 2.0).max(0.0),
                "right" => (content_w - line.width).max(0.0),
                _ => 0.0,
            };
        let max_size = line.segs.iter().map(|s| s.size).fold(d.size, f64::max);
        let baseline_px = offset_y + line.y + line.height * 0.5 + max_size * 0.34;
        for seg in &line.segs {
            let font = font_name(seg.bold, seg.italic);
            fill_color(c, &seg.color);
            ops(c, &format!("BT /{} {:.2} Tf 1 0 0 1 {:.2} {:.2} Td (", font, seg.size * k, x_px * k, -baseline_px * k));
            c.extend_from_slice(&winansi(&seg.text));
            ops(c, ") Tj ET\n");
            if seg.underline {
                let lw = (seg.size * 0.06).max(0.6) * k;
                let uy = -(baseline_px + seg.size * 0.12) * k;
                ops(c, &format!("{lw:.2} w {:.2} {uy:.2} m {:.2} {uy:.2} l S\n", x_px * k, (x_px + seg.width) * k));
            }
            x_px += seg.width;
        }
    }
}

fn rgb_image_bytes(bytes: &[u8]) -> CoreResult<(u32, u32, Vec<u8>)> {
    let img = image::load_from_memory(bytes)?.to_rgba8();
    let (w, h) = img.dimensions();
    let mut rgb = Vec::with_capacity((w as usize) * (h as usize) * 3);
    for px in img.pixels() {
        let a = px[3] as f32 / 255.0;
        for i in 0..3 {
            rgb.push((px[i] as f32 * a + 255.0 * (1.0 - a)).round().clamp(0.0, 255.0) as u8);
        }
    }
    Ok((w, h, rgb))
}

fn deflate(data: &[u8]) -> CoreResult<Vec<u8>> {
    let mut enc = ZlibEncoder::new(Vec::new(), Compression::default());
    enc.write_all(data)?;
    Ok(enc.finish()?)
}

impl<'a> PdfBuilder<'a> {
    fn gs_for(&mut self, alpha: f64) -> Option<String> {
        let alpha = alpha.clamp(0.0, 1.0);
        if alpha >= 0.995 {
            return None;
        }
        let rounded = (alpha * 100.0).round() / 100.0;
        if let Some((name, _)) = self.gs.iter().find(|(_, a)| (*a - rounded).abs() < 0.001) {
            return Some(name.clone());
        }
        let name = format!("GS{}", self.gs.len() + 1);
        self.gs.push((name.clone(), rounded));
        Some(name)
    }

    fn add_rgb_image(&mut self, mime: &str, data_url: &str, label: &str) -> Option<String> {
        let bytes = match read_data_url(data_url) {
            Ok((_, bytes)) => bytes,
            Err(err) => {
                self.warnings.push(format!("Image '{label}' could not be decoded: {err}"));
                return None;
            }
        };
        let _ = mime;
        match rgb_image_bytes(&bytes) {
            Ok((w, h, rgb)) => match deflate(&rgb) {
                Ok(compressed) => {
                    let stream = Stream::new(
                        dictionary! {
                            "Type" => "XObject",
                            "Subtype" => "Image",
                            "Width" => w as i64,
                            "Height" => h as i64,
                            "ColorSpace" => "DeviceRGB",
                            "BitsPerComponent" => 8,
                            "Filter" => "FlateDecode",
                        },
                        compressed,
                    );
                    let id = self.doc.add_object(stream);
                    self.next_image += 1;
                    let name = format!("Im{}", self.next_image);
                    self.xobjects.push((name.clone(), id));
                    Some(name)
                }
                Err(err) => {
                    self.warnings.push(format!("Image '{label}' could not be compressed: {err}"));
                    None
                }
            },
            Err(err) => {
                self.warnings.push(format!("Image '{label}' uses an unsupported image format: {err}"));
                None
            }
        }
    }

    fn draw_object(&mut self, c: &mut Vec<u8>, obj: &Value) {
        let kind = kind_of(obj);
        let alpha = f(obj, "opacity", 1.0).clamp(0.0, 1.0);
        match kind.as_str() {
            "shape" => self.draw_shape(c, obj, alpha),
            "text" => self.draw_text(c, obj, alpha),
            "sticky" => self.draw_sticky(c, obj, alpha),
            "stroke" => self.draw_stroke(c, obj, alpha),
            "connector" => self.draw_connector(c, obj, alpha),
            "image" => self.draw_image(c, obj, alpha),
            "table" => self.draw_table(c, obj, alpha),
            other => self.warnings.push(format!("PDF export skipped unsupported object type '{other}'")),
        }
    }

    fn draw_shape(&mut self, c: &mut Vec<u8>, obj: &Value, alpha: f64) {
        let (_, _, w, h) = bounds_of(obj);
        if w <= 0.0 || h <= 0.0 {
            return;
        }
        let st = style_of(obj).clone();
        let shape_kind = s(obj, "shape").unwrap_or_else(|| "rectangle".into());
        let geom = shape_geometry(&shape_kind, w, h, Some(obj));
        let fill = optional_color(&st, "fill");
        let stroke = optional_color(&st, "stroke");
        let stroke_w = f(&st, "strokeWidth", 2.0).max(0.0);
        let fill_alpha = alpha * f(&st, "fillOpacity", 1.0).clamp(0.0, 1.0);
        let stroke_alpha = alpha * f(&st, "opacity", 1.0).clamp(0.0, 1.0);
        let dash = dash_of(&st);
        begin_frame(c, obj, self.page_h_pt);
        if let Some(fill_hex) = &fill {
            let gs = self.gs_for(fill_alpha);
            use_gs(c, &gs);
            fill_color(c, fill_hex);
            ops(c, "[] 0 d\n");
            write_geom_path(c, &geom, w, h);
            ops(c, "f\n");
        }
        if let Some(stroke_hex) = &stroke {
            if stroke_w > 0.0 {
                let gs = self.gs_for(stroke_alpha);
                use_gs(c, &gs);
                stroke_color(c, stroke_hex);
                line_style(c, stroke_w * PX_TO_PT, &dash);
                write_geom_path(c, &geom, w, h);
                ops(c, "S\n");
            }
        }
        if let Some(text) = s(obj, "text").filter(|t| !t.trim().is_empty()) {
            let gs = self.gs_for(alpha);
            use_gs(c, &gs);
            let size = 14.0;
            let d = TextDefaults {
                family: "Inter".into(),
                size,
                color: "#111827".into(),
                bold: false,
                italic: false,
                underline: false,
                align: "center".into(),
                line_height: 1.3,
                letter_spacing: 0.0,
            };
            let paragraphs = plain_paragraphs(&text, false, &d.color, size, &d.family, "center");
            let (lines, total) = layout_paragraphs(&paragraphs, (w - 16.0).max(16.0), &d);
            let offset = ((h - total) / 2.0).max(4.0);
            emit_lines(c, &lines, w, 8.0, offset, &d);
        }
        end_frame(c);
    }

    fn draw_text(&mut self, c: &mut Vec<u8>, obj: &Value, alpha: f64) {
        let (_, _, w, h) = bounds_of(obj);
        if w <= 0.0 || h <= 0.0 {
            return;
        }
        let st = style_of(obj);
        let d = TextDefaults::from_text_object(obj);
        let padding = f(st, "padding", 4.0);
        begin_frame(c, obj, self.page_h_pt);
        if let Some(bg) = optional_color(st, "backgroundColor") {
            let gs = self.gs_for(alpha);
            use_gs(c, &gs);
            fill_color(c, &bg);
            ops(c, &format!("0 {:.2} {:.2} {:.2} re f\n", -h * PX_TO_PT, w * PX_TO_PT, h * PX_TO_PT));
        }
        let gs = self.gs_for(alpha);
        use_gs(c, &gs);
        let (lines, _) = layout_text_object(obj);
        emit_lines(c, &lines, w, padding, padding, &d);
        end_frame(c);
    }

    fn draw_sticky(&mut self, c: &mut Vec<u8>, obj: &Value, alpha: f64) {
        let (_, _, w, h) = bounds_of(obj);
        if w <= 0.0 || h <= 0.0 {
            return;
        }
        let st = style_of(obj);
        let fill = color_or(st, "fill", "#FEF3C7");
        let color = color_or(st, "textColor", "#1F2937");
        let size = f(st, "fontSize", 16.0);
        let family = s(st, "fontFamily").unwrap_or_else(|| "Inter".into());
        begin_frame(c, obj, self.page_h_pt);
        let gs = self.gs_for(alpha);
        use_gs(c, &gs);
        fill_color(c, &fill);
        round_rect_path(c, 0.0, 0.0, w * PX_TO_PT, h * PX_TO_PT, 8.0 * PX_TO_PT);
        ops(c, "f\n");
        let d = TextDefaults {
            family: family.clone(),
            size,
            color,
            bold: false,
            italic: false,
            underline: false,
            align: "left".into(),
            line_height: 1.35,
            letter_spacing: 0.0,
        };
        let paragraphs = plain_paragraphs(&s(obj, "text").unwrap_or_default(), false, &d.color, size, &family, "left");
        let pad = 12.0;
        let (lines, _) = layout_paragraphs(&paragraphs, (w - pad * 2.0).max(16.0), &d);
        emit_lines(c, &lines, w, pad, pad, &d);
        end_frame(c);
    }

    fn draw_stroke(&mut self, c: &mut Vec<u8>, obj: &Value, alpha: f64) {
        let pts = points_of(obj);
        if pts.is_empty() {
            return;
        }
        let (x, y, _, _) = bounds_of(obj);
        let st = style_of(obj);
        let color = color_or(st, "color", "#111827");
        let width = f(st, "width", 2.0).max(0.4);
        let opacity = alpha * f(st, "opacity", 1.0).clamp(0.0, 1.0);
        let local: Vec<(f64, f64)> = pts.iter().map(|(px, py)| (px - x, py - y)).collect();
        begin_frame(c, obj, self.page_h_pt);
        let gs = self.gs_for(opacity);
        use_gs(c, &gs);
        if local.len() == 1 {
            fill_color(c, &color);
            let r = width / 2.0;
            let (lx, ly) = local[0];
            ellipse_path(c, lx * PX_TO_PT, -ly * PX_TO_PT, r * PX_TO_PT, r * PX_TO_PT);
            ops(c, "f\n");
        } else {
            stroke_color(c, &color);
            line_style(c, width * PX_TO_PT, &dash_of(st));
            local_polyline(c, &local, false);
            ops(c, "S\n");
        }
        end_frame(c);
    }

    fn draw_connector(&mut self, c: &mut Vec<u8>, obj: &Value, alpha: f64) {
        let st = style_of(obj);
        let color = color_or(st, "color", "#111827");
        let width = f(st, "width", 2.0).max(0.5);
        let opacity = alpha * f(st, "opacity", 1.0).clamp(0.0, 1.0);
        let start = obj.get("start").cloned().unwrap_or(Value::Null);
        let end = obj.get("end").cloned().unwrap_or(Value::Null);
        let sx = f(&start, "x", 0.0);
        let sy = f(&start, "y", 0.0);
        let ex = f(&end, "x", 0.0);
        let ey = f(&end, "y", 0.0);
        if (sx - ex).abs() < 0.01 && (sy - ey).abs() < 0.01 {
            return;
        }
        let routing = s(obj, "routing").unwrap_or_else(|| "straight".into());
        let mut pts: Vec<(f64, f64)> = match routing.as_str() {
            "elbow" => vec![(sx, sy), (ex, sy), (ex, ey)],
            "curved" => {
                let c1 = (sx + (ex - sx) * 0.5, sy);
                let c2 = (ex - (ex - sx) * 0.5, ey);
                (0..=24)
                    .map(|i| {
                        let t = i as f64 / 24.0;
                        let u = 1.0 - t;
                        let bx = u * u * u * sx + 3.0 * u * u * t * c1.0 + 3.0 * u * t * t * c2.0 + t * t * t * ex;
                        let by = u * u * u * sy + 3.0 * u * u * t * c1.1 + 3.0 * u * t * t * c2.1 + t * t * t * ey;
                        (bx, by)
                    })
                    .collect()
            }
            _ => vec![(sx, sy), (ex, ey)],
        };
        // Work in page coordinates, then flip into PDF space.
        let page_h = self.page_h_pt;
        let to_pdf = |p: (f64, f64)| (p.0 * PX_TO_PT, page_h - p.1 * PX_TO_PT);
        let gs = self.gs_for(opacity);
        let arrow_start = b(obj, "arrowStart", false);
        let arrow_end = b(obj, "arrowEnd", true);
        let arrow_len = (width * 4.0).max(10.0);

        let trim = |pts: &mut Vec<(f64, f64)>, at_start: bool, at_end: bool| {
            if at_end && pts.len() >= 2 {
                let n = pts.len();
                let a = pts[n - 2];
                let bpt = pts[n - 1];
                let len = ((bpt.0 - a.0).powi(2) + (bpt.1 - a.1).powi(2)).sqrt();
                if len > 1e-6 {
                    let r = (arrow_len * 0.8 / len).min(1.0);
                    pts[n - 1] = (bpt.0 - (bpt.0 - a.0) * r, bpt.1 - (bpt.1 - a.1) * r);
                }
            }
            if at_start && pts.len() >= 2 {
                let a = pts[0];
                let bpt = pts[1];
                let len = ((bpt.0 - a.0).powi(2) + (bpt.1 - a.1).powi(2)).sqrt();
                if len > 1e-6 {
                    let r = (arrow_len * 0.8 / len).min(1.0);
                    pts[0] = (a.0 + (bpt.0 - a.0) * r, a.1 + (bpt.1 - a.1) * r);
                }
            }
        };
        let tip_end = *pts.last().unwrap();
        let tip_start = pts[0];
        let mut line_pts = pts.clone();
        trim(&mut line_pts, arrow_start, arrow_end);
        let _ = &mut pts;

        use_gs(c, &gs);
        stroke_color(c, &color);
        line_style(c, width * PX_TO_PT, &dash_of(st));
        let pdf_pts: Vec<(f64, f64)> = line_pts.iter().map(|p| to_pdf(*p)).collect();
        for (i, (px, py)) in pdf_pts.iter().enumerate() {
            ops(c, &format!("{px:.2} {py:.2} {}\n", if i == 0 { "m" } else { "l" }));
        }
        ops(c, "S\n");

        let mut arrow = |tip: (f64, f64), from: (f64, f64)| {
            let dx = tip.0 - from.0;
            let dy = tip.1 - from.1;
            let len = (dx * dx + dy * dy).sqrt();
            if len < 1e-6 {
                return;
            }
            let ux = dx / len;
            let uy = dy / len;
            let base = (tip.0 - ux * arrow_len, tip.1 - uy * arrow_len);
            let half = arrow_len * 0.42;
            let left = (base.0 - uy * half, base.1 + ux * half);
            let right = (base.0 + uy * half, base.1 - ux * half);
            let p1 = to_pdf(tip);
            let p2 = to_pdf(left);
            let p3 = to_pdf(right);
            fill_color(c, &color);
            ops(c, &format!("{:.2} {:.2} m {:.2} {:.2} l {:.2} {:.2} l h f\n", p1.0, p1.1, p2.0, p2.1, p3.0, p3.1));
        };
        if arrow_end {
            let n = line_pts.len();
            let prev = line_pts[n.saturating_sub(2)];
            arrow(tip_end, prev);
        }
        if arrow_start {
            arrow(tip_start, line_pts[1.min(line_pts.len() - 1)]);
        }
    }

    fn draw_image(&mut self, c: &mut Vec<u8>, obj: &Value, alpha: f64) {
        let (_, _, w, h) = bounds_of(obj);
        if w <= 0.0 || h <= 0.0 {
            return;
        }
        let asset_id = s(obj, "assetId").unwrap_or_default();
        let data = self.req.assets.get(&asset_id).map(|a| (a.mime.clone(), a.data_url.clone()));
        let Some((mime, data_url)) = data else {
            self.warnings.push(format!("Image asset '{asset_id}' is missing and was skipped"));
            return;
        };
        let Some(name) = self.add_rgb_image(&mime, &data_url, &asset_id) else {
            return;
        };
        let mask = s(obj, "mask").unwrap_or_else(|| "none".into());
        let crop = obj.get("crop").and_then(Value::as_object);
        // Crop fields: { x, y, width, height } normalized to 0..1.
        let (crop_x, crop_y, crop_w, crop_h) = match crop {
            Some(crop) => (
                crop.get("x").and_then(Value::as_f64).unwrap_or(0.0).clamp(0.0, 0.99),
                crop.get("y").and_then(Value::as_f64).unwrap_or(0.0).clamp(0.0, 0.99),
                crop.get("width").and_then(Value::as_f64).unwrap_or(1.0).clamp(0.01, 1.0),
                crop.get("height").and_then(Value::as_f64).unwrap_or(1.0).clamp(0.01, 1.0),
            ),
            None => (0.0, 0.0, 1.0, 1.0),
        };
        let k = PX_TO_PT;
        let wk = w * k;
        let hk = h * k;
        begin_frame(c, obj, self.page_h_pt);
        let gs = self.gs_for(alpha);
        use_gs(c, &gs);
        // Clip to the object bounds (or an ellipse for circular masks).
        if mask == "circle" {
            ellipse_path(c, wk / 2.0, -hk / 2.0, wk / 2.0, hk / 2.0);
        } else if mask == "rounded" {
            round_rect_path(c, 0.0, 0.0, wk, hk, 12.0 * k);
        } else {
            ops(c, &format!("0 {:.2} {wk:.2} {hk:.2} re\n", -hk));
        }
        ops(c, "W n\n");
        let dw = wk / crop_w;
        let dh = hk / crop_h;
        let tx = -crop_x * dw;
        let ty = crop_y * dh;
        ops(c, &format!("q {dw:.2} 0 0 {:.2} {tx:.2} {ty:.2} cm /{name} Do Q\n", -dh));
        end_frame(c);
    }

    fn draw_table(&mut self, c: &mut Vec<u8>, obj: &Value, alpha: f64) {
        let (_, _, w, h) = bounds_of(obj);
        let rows: Vec<Vec<String>> = obj
            .get("rows")
            .and_then(Value::as_array)
            .map(|r| {
                r.iter()
                    .map(|row| {
                        row.as_array()
                            .map(|cells| cells.iter().map(|c| c.as_str().unwrap_or("").to_string()).collect())
                            .unwrap_or_default()
                    })
                    .collect()
            })
            .unwrap_or_default();
        if rows.is_empty() || w <= 0.0 || h <= 0.0 {
            return;
        }
        let st = style_of(obj);
        let cols = rows.iter().map(Vec::len).max().unwrap_or(1).max(1);
        let row_count = rows.len();
        let cell_w = w / cols as f64;
        let cell_h = h / row_count as f64;
        let border = color_or(st, "borderColor", "#D4D4D8");
        let header_fill = color_or(st, "headerFill", "#F4F4F5");
        let cell_fill = color_or(st, "cellFill", "#FFFFFF");
        let text_color = color_or(st, "textColor", "#111827");
        let font_size = f(st, "fontSize", 14.0);
        let family = s(st, "fontFamily").unwrap_or_else(|| "Inter".into());
        let k = PX_TO_PT;
        begin_frame(c, obj, self.page_h_pt);
        let gs = self.gs_for(alpha);
        use_gs(c, &gs);
        let d = TextDefaults {
            family: family.clone(),
            size: font_size,
            color: text_color.clone(),
            bold: false,
            italic: false,
            underline: false,
            align: "left".into(),
            line_height: 1.25,
            letter_spacing: 0.0,
        };
        for (r, row) in rows.iter().enumerate() {
            for col in 0..cols {
                let x0 = col as f64 * cell_w;
                let top = r as f64 * cell_h;
                fill_color(c, if r == 0 { &header_fill } else { &cell_fill });
                ops(c, &format!("{:.2} {:.2} {:.2} {:.2} re f\n", x0 * k, -(top + cell_h) * k, cell_w * k, cell_h * k));
                let cell_text = row.get(col).cloned().unwrap_or_default();
                if !cell_text.is_empty() {
                    let paragraphs = plain_paragraphs(&cell_text, r == 0, &text_color, font_size, &family, "left");
                    let pad = 6.0;
                    let (lines, total) = layout_paragraphs(&paragraphs, (cell_w - pad * 2.0).max(8.0), &d);
                    let offset = top + ((cell_h - total) / 2.0).max(2.0);
                    // Shift the cell text into its column with a translation matrix.
                    ops(c, &format!("q 1 0 0 1 {:.2} 0 cm\n", x0 * k));
                    emit_lines(c, &lines, cell_w, pad, offset, &d);
                    ops(c, "Q\n");
                }
            }
        }
        stroke_color(c, &border);
        line_style(c, 1.0 * k, "solid");
        for r in 0..=row_count {
            let y = -(r as f64 * cell_h) * k;
            ops(c, &format!("0 {y:.2} m {:.2} {y:.2} l S\n", w * k));
        }
        for col in 0..=cols {
            let x = col as f64 * cell_w * k;
            ops(c, &format!("{x:.2} 0 m {x:.2} {:.2} l S\n", -h * k));
        }
        end_frame(c);
    }
}

pub fn write_pdf(req: &ExportRequest, path: &Path) -> CoreResult<Vec<String>> {
    if req.pages.is_empty() {
        return Err(CoreError::new("There are no pages to export"));
    }
    let mut b = PdfBuilder {
        doc: Document::with_version("1.5"),
        req,
        page_h_pt: 0.0,
        xobjects: Vec::new(),
        gs: Vec::new(),
        next_image: 0,
        warnings: Vec::new(),
    };
    let pages_id = b.doc.new_object_id();
    let fonts = [
        ("F1", "Helvetica"),
        ("F2", "Helvetica-Bold"),
        ("F3", "Helvetica-Oblique"),
        ("F4", "Helvetica-BoldOblique"),
    ];
    let mut font_ids: Vec<(&str, ObjectId)> = Vec::new();
    for (name, base) in fonts {
        let id = b.doc.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "Type1",
            "BaseFont" => base,
            "Encoding" => "WinAnsiEncoding",
        });
        font_ids.push((name, id));
    }

    let mut page_ids: Vec<ObjectId> = Vec::new();
    for page in &req.pages {
        b.xobjects.clear();
        b.gs.clear();
        b.next_image = 0;
        let w_pt = page.width * PX_TO_PT;
        let h_pt = page.height * PX_TO_PT;
        b.page_h_pt = h_pt;
        let mut c: Vec<u8> = Vec::new();

        let bg = &page.background;
        if req.options.include_background {
            let bg_color = color_or(bg, "color", "#FFFFFF");
            if bg_color != "transparent" {
                fill_color(&mut c, &bg_color);
                ops(&mut c, &format!("0 0 {w_pt:.2} {h_pt:.2} re f\n"));
            }
            let pattern = s(bg, "pattern").unwrap_or_else(|| "none".into());
            if pattern != "none" {
                let grid = f(bg, "gridSize", 24.0).max(4.0);
                let grid_color = color_or(bg, "gridColor", "#D4D4D8");
                stroke_color(&mut c, &grid_color);
                ops(&mut c, "0.5 w 0 J\n");
                let cols = (page.width / grid).ceil() as usize;
                let rows = (page.height / grid).ceil() as usize;
                if cols + rows <= 800 {
                    if pattern == "grid" || pattern == "lines" {
                        for i in 1..rows {
                            let yy = h_pt - i as f64 * grid * PX_TO_PT;
                            ops(&mut c, &format!("0 {yy:.2} m {w_pt:.2} {yy:.2} l S\n"));
                        }
                    }
                    if pattern == "grid" {
                        for i in 1..cols {
                            let xx = i as f64 * grid * PX_TO_PT;
                            ops(&mut c, &format!("{xx:.2} 0 m {xx:.2} {h_pt:.2} l S\n"));
                        }
                    }
                    if pattern == "dots" {
                        fill_color(&mut c, &grid_color);
                        for ix in 1..cols {
                            for iy in 1..rows {
                                let xx = ix as f64 * grid * PX_TO_PT;
                                let yy = h_pt - iy as f64 * grid * PX_TO_PT;
                                ops(&mut c, &format!("{xx:.2} {yy:.2} 1.1 1.1 re f\n"));
                            }
                        }
                    }
                }
            }
        }

        if let Some(pdf_bg) = &page.pdf_background {
            if let Some(name) = b.add_rgb_image(&pdf_bg.mime, &pdf_bg.data_url, "pdf page") {
                ops(&mut c, &format!("q {w_pt:.2} 0 0 {h_pt:.2} 0 0 cm /{name} Do Q\n"));
            }
        }

        for obj in &page.objects {
            b.draw_object(&mut c, obj);
        }

        let mut res = Dictionary::new();
        let mut font_dict = Dictionary::new();
        for (name, id) in &font_ids {
            font_dict.set(*name, *id);
        }
        res.set("Font", Object::Dictionary(font_dict));
        if !b.xobjects.is_empty() {
            let mut xd = Dictionary::new();
            for (name, id) in &b.xobjects {
                xd.set(name.as_str(), *id);
            }
            res.set("XObject", Object::Dictionary(xd));
        }
        if !b.gs.is_empty() {
            let mut gd = Dictionary::new();
            for (name, alpha) in &b.gs {
                let id = b.doc.add_object(dictionary! {
                    "Type" => "ExtGState",
                    "ca" => Object::Real(*alpha as f32),
                    "CA" => Object::Real(*alpha as f32),
                });
                gd.set(name.as_str(), id);
            }
            res.set("ExtGState", Object::Dictionary(gd));
        }
        let resources_id = b.doc.add_object(res);
        let content_id = b.doc.add_object(Stream::new(Dictionary::new(), c));
        let page_id = b.doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "Contents" => content_id,
            "Resources" => resources_id,
            "MediaBox" => vec![
                Object::Integer(0),
                Object::Integer(0),
                Object::Real(w_pt as f32),
                Object::Real(h_pt as f32),
            ],
        });
        page_ids.push(page_id);
    }

    let kids: Vec<Object> = page_ids.iter().map(|id| Object::Reference(*id)).collect();
    b.doc.objects.insert(
        pages_id,
        Object::Dictionary(dictionary! {
            "Type" => "Pages",
            "Kids" => kids,
            "Count" => page_ids.len() as i64,
        }),
    );
    let catalog_id = b.doc.add_object(dictionary! {
        "Type" => "Catalog",
        "Pages" => pages_id,
    });
    b.doc.trailer.set("Root", catalog_id);
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)?;
        }
    }
    b.doc.save(path)?;
    Ok(b.warnings)
}
