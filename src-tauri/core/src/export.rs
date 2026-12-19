//! Export request model, shared object/style parsing, shape geometry, text layout
//! and the export dispatcher. PDF, PPTX, SVG, HTML and Markdown exporters build on this.

use crate::error::{CoreError, CoreResult};
use crate::fsutil::{atomic_write, read_data_url};
use crate::pdf_out;
use crate::pptx_out;
use crate::vector_out;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::path::Path;

pub const PX_TO_PT: f64 = 0.75; // 96 dpi pixels -> PDF points

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportAsset {
    #[serde(default)]
    pub name: Option<String>,
    pub mime: String,
    pub data_url: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportImage {
    pub mime: String,
    pub data_url: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportOptions {
    #[serde(default = "default_true")]
    pub include_background: bool,
    #[serde(default = "default_true")]
    pub include_notes: bool,
    #[serde(default)]
    pub include_grid: bool,
    #[serde(default)]
    pub scale: Option<f64>,
    #[serde(default)]
    pub quality: Option<f64>,
}

impl Default for ExportOptions {
    fn default() -> Self {
        ExportOptions { include_background: true, include_notes: true, include_grid: false, scale: None, quality: None }
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportPage {
    pub id: String,
    #[serde(default)]
    pub title: String,
    pub width: f64,
    pub height: f64,
    #[serde(default)]
    pub background: Value,
    #[serde(default)]
    pub objects: Vec<Value>,
    #[serde(default)]
    pub notes: Option<String>,
    #[serde(default)]
    pub pdf_background: Option<ExportImage>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportRequest {
    pub format: String,
    pub path: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub pages: Vec<ExportPage>,
    #[serde(default)]
    pub assets: HashMap<String, ExportAsset>,
    #[serde(default)]
    pub options: ExportOptions,
    #[serde(default)]
    pub document_json: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult {
    pub path: String,
    pub bytes: usize,
    pub format: String,
    pub warnings: Vec<String>,
}

// ---------------------------------------------------------------------------- value helpers

pub fn s(o: &Value, key: &str) -> Option<String> {
    o.get(key).and_then(Value::as_str).map(str::to_string)
}

pub fn f(o: &Value, key: &str, default: f64) -> f64 {
    o.get(key).and_then(Value::as_f64).filter(|v| v.is_finite()).unwrap_or(default)
}

pub fn b(o: &Value, key: &str, default: bool) -> bool {
    o.get(key).and_then(Value::as_bool).unwrap_or(default)
}

pub fn kind_of(o: &Value) -> String {
    s(o, "type").unwrap_or_default()
}

pub fn style_of(o: &Value) -> &Value {
    static NULL: Value = Value::Null;
    o.get("style").unwrap_or(&NULL)
}

pub fn bounds_of(o: &Value) -> (f64, f64, f64, f64) {
    (f(o, "x", 0.0), f(o, "y", 0.0), f(o, "width", 0.0), f(o, "height", 0.0))
}

pub fn hex_to_rgb(hex: &str) -> (f64, f64, f64) {
    let h = hex.trim().trim_start_matches('#');
    let parse = |s: &str| u8::from_str_radix(s, 16).unwrap_or(0) as f64 / 255.0;
    match h.len() {
        3 => {
            let r = h.chars().nth(0).and_then(|c| c.to_digit(16)).unwrap_or(0) as f64 * 17.0 / 255.0;
            let g = h.chars().nth(1).and_then(|c| c.to_digit(16)).unwrap_or(0) as f64 * 17.0 / 255.0;
            let bl = h.chars().nth(2).and_then(|c| c.to_digit(16)).unwrap_or(0) as f64 * 17.0 / 255.0;
            (r, g, bl)
        }
        6 | 8 => (parse(&h[0..2]), parse(&h[2..4]), parse(&h[4..6])),
        _ => (0.0, 0.0, 0.0),
    }
}

pub fn hex_clean(hex: &str) -> String {
    let h = hex.trim().trim_start_matches('#').to_ascii_uppercase();
    match h.len() {
        6 => h,
        8 => h[0..6].to_string(),
        3 => h.chars().flat_map(|c| [c, c]).collect(),
        _ => "000000".to_string(),
    }
}

pub fn color_or(o: &Value, key: &str, default: &str) -> String {
    match o.get(key).and_then(Value::as_str) {
        Some(c) if !c.trim().is_empty() && c != "none" && c != "transparent" => c.to_string(),
        _ => default.to_string(),
    }
}

pub fn optional_color(o: &Value, key: &str) -> Option<String> {
    match o.get(key).and_then(Value::as_str) {
        Some(c) if !c.trim().is_empty() && c != "none" && c != "transparent" => Some(c.to_string()),
        _ => None,
    }
}

pub fn dash_of(o: &Value) -> String {
    s(o, "dash").unwrap_or_else(|| "solid".into())
}

pub fn points_of(o: &Value) -> Vec<(f64, f64)> {
    o.get("points")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|p| {
                    if let Some(obj) = p.as_object() {
                        Some((
                            obj.get("x").and_then(Value::as_f64).unwrap_or(0.0),
                            obj.get("y").and_then(Value::as_f64).unwrap_or(0.0),
                        ))
                    } else if let Some(pair) = p.as_array() {
                        Some((
                            pair.first().and_then(Value::as_f64).unwrap_or(0.0),
                            pair.get(1).and_then(Value::as_f64).unwrap_or(0.0),
                        ))
                    } else {
                        None
                    }
                })
                .collect()
        })
        .unwrap_or_default()
}

// ---------------------------------------------------------------------------- shape geometry

#[derive(Debug, Clone)]
pub enum Geometry {
    Rect,
    RoundRect(f64),
    Ellipse,
    Polygon(Vec<(f64, f64)>),
}

/// Geometry of a shape in local pixel coordinates (origin at the shape's top-left).
pub fn shape_geometry(kind: &str, w: f64, h: f64, custom: Option<&Value>) -> Geometry {
    let w = w.max(0.0);
    let h = h.max(0.0);
    let scale = |pts: Vec<(f64, f64)>| -> Vec<(f64, f64)> {
        let min_x = pts.iter().map(|p| p.0).fold(f64::MAX, f64::min);
        let max_x = pts.iter().map(|p| p.0).fold(f64::MIN, f64::max);
        let min_y = pts.iter().map(|p| p.1).fold(f64::MAX, f64::min);
        let max_y = pts.iter().map(|p| p.1).fold(f64::MIN, f64::max);
        let sx = if (max_x - min_x).abs() > 1e-9 { w / (max_x - min_x) } else { 0.0 };
        let sy = if (max_y - min_y).abs() > 1e-9 { h / (max_y - min_y) } else { 0.0 };
        pts.into_iter().map(|(x, y)| ((x - min_x) * sx, (y - min_y) * sy)).collect()
    };
    match kind {
        "roundRect" => Geometry::RoundRect((w.min(h) * 0.16).min(24.0)),
        "circle" | "ellipse" | "cloud" | "heart" => Geometry::Ellipse,
        "triangle" => Geometry::Polygon(vec![(w / 2.0, 0.0), (w, h), (0.0, h)]),
        "diamond" | "decision" => Geometry::Polygon(vec![(w / 2.0, 0.0), (w, h / 2.0), (w / 2.0, h), (0.0, h / 2.0)]),
        "pentagon" => Geometry::Polygon(scale(crate::drawing::regular_polygon(0.0, 0.0, 1.0, 5, 0.0).iter().map(|p| (p.x, p.y)).collect())),
        "hexagon" => Geometry::Polygon(scale(crate::drawing::regular_polygon(0.0, 0.0, 1.0, 6, 0.0).iter().map(|p| (p.x, p.y)).collect())),
        "star" => Geometry::Polygon(scale(crate::drawing::star_points(0.0, 0.0, 1.0, 0.42, 5).iter().map(|p| (p.x, p.y)).collect())),
        "parallelogram" | "data" => Geometry::Polygon(vec![(w * 0.22, 0.0), (w, 0.0), (w * 0.78, h), (0.0, h)]),
        "trapezoid" => Geometry::Polygon(vec![(w * 0.2, 0.0), (w * 0.8, 0.0), (w, h), (0.0, h)]),
        "arrowRight" => Geometry::Polygon(vec![
            (0.0, h * 0.28), (w * 0.6, h * 0.28), (w * 0.6, 0.0), (w, h * 0.5),
            (w * 0.6, h), (w * 0.6, h * 0.72), (0.0, h * 0.72),
        ]),
        "arrowLeft" => Geometry::Polygon(vec![
            (w, h * 0.28), (w * 0.4, h * 0.28), (w * 0.4, 0.0), (0.0, h * 0.5),
            (w * 0.4, h), (w * 0.4, h * 0.72), (w, h * 0.72),
        ]),
        "arrowUp" => Geometry::Polygon(vec![
            (w * 0.28, h), (w * 0.28, h * 0.4), (0.0, h * 0.4), (w * 0.5, 0.0),
            (w, h * 0.4), (w * 0.72, h * 0.4), (w * 0.72, h),
        ]),
        "arrowDown" => Geometry::Polygon(vec![
            (w * 0.28, 0.0), (w * 0.28, h * 0.6), (0.0, h * 0.6), (w * 0.5, h),
            (w, h * 0.6), (w * 0.72, h * 0.6), (w * 0.72, 0.0),
        ]),
        "doubleArrow" => Geometry::Polygon(vec![
            (0.0, h * 0.5), (w * 0.22, 0.0), (w * 0.22, h * 0.28), (w * 0.78, h * 0.28),
            (w * 0.78, 0.0), (w, h * 0.5), (w * 0.78, h), (w * 0.78, h * 0.72),
            (w * 0.22, h * 0.72), (w * 0.22, h),
        ]),
        "document" => Geometry::Polygon(vec![
            (0.0, 0.0), (w, 0.0), (w, h * 0.86), (w * 0.75, h), (w * 0.5, h * 0.86), (w * 0.25, h), (0.0, h * 0.86),
        ]),
        "terminator" => Geometry::RoundRect((h / 2.0).min(w / 2.0)),
        "cylinder" | "can" => Geometry::RoundRect((h * 0.14).min(w * 0.3)),
        "freeform" => {
            let pts: Vec<(f64, f64)> = custom.map(points_of).unwrap_or_default();
            if pts.len() >= 3 {
                Geometry::Polygon(pts.into_iter().map(|(x, y)| (x.min(w).max(0.0), y.min(h).max(0.0))).collect())
            } else {
                Geometry::Rect
            }
        }
        "process" | "rectangle" | "rect" => Geometry::Rect,
        _ => Geometry::Rect,
    }
}

/// Map a Sketrix shape kind to an OOXML preset geometry name.
pub fn ooxml_preset(kind: &str) -> &'static str {
    match kind {
        "roundRect" => "roundRect",
        "circle" | "ellipse" | "cloud" | "heart" => {
            if kind == "cloud" {
                "cloud"
            } else if kind == "heart" {
                "heart"
            } else {
                "ellipse"
            }
        }
        "triangle" => "triangle",
        "diamond" | "decision" => "diamond",
        "pentagon" => "pentagon",
        "hexagon" => "hexagon",
        "star" => "star5",
        "parallelogram" | "data" => "parallelogram",
        "trapezoid" => "trapezoid",
        "arrowRight" => "rightArrow",
        "arrowLeft" => "leftArrow",
        "arrowUp" => "upArrow",
        "arrowDown" => "downArrow",
        "doubleArrow" => "leftRightArrow",
        "document" => "flowChartDocument",
        "terminator" => "flowChartTerminator",
        "cylinder" | "can" => "can",
        "process" => "flowChartProcess",
        _ => "rect",
    }
}

// ---------------------------------------------------------------------------- text layout

#[derive(Debug, Clone)]
pub struct TextSeg {
    pub text: String,
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub color: String,
    pub size: f64,
    pub family: String,
    pub link: Option<String>,
    pub width: f64,
}

#[derive(Debug, Clone)]
pub struct TextLine {
    pub segs: Vec<TextSeg>,
    pub width: f64,
    pub height: f64,
    pub y: f64,
    pub align: String,
}

#[derive(Debug, Clone)]
pub struct TextDefaults {
    pub family: String,
    pub size: f64,
    pub color: String,
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub align: String,
    pub line_height: f64,
    pub letter_spacing: f64,
}

impl TextDefaults {
    pub fn from_text_object(obj: &Value) -> Self {
        let st = style_of(obj);
        TextDefaults {
            family: s(st, "fontFamily").unwrap_or_else(|| "Inter".into()),
            size: f(st, "fontSize", 18.0).max(1.0),
            color: color_or(st, "color", "#111827"),
            bold: b(st, "bold", false),
            italic: b(st, "italic", false),
            underline: b(st, "underline", false),
            align: s(st, "align").unwrap_or_else(|| "left".into()),
            line_height: f(st, "lineHeight", 1.35).max(0.5),
            letter_spacing: f(st, "letterSpacing", 0.0),
        }
    }
}

/// Approximate glyph advance width in pixels for Helvetica-class fonts.
pub fn measure_text(text: &str, size: f64, bold: bool) -> f64 {
    let sum: f64 = text
        .chars()
        .map(|c| match c {
            ' ' => 0.28,
            'i' | 'l' | 'I' | '.' | ',' | '\'' | '!' | ':' | ';' | '|' => 0.27,
            'm' | 'w' | 'M' | 'W' => 0.83,
            'f' | 't' | 'r' | 'j' | '(' | ')' | '-' | '/' => 0.33,
            '•' => 0.35,
            c if c.is_uppercase() => 0.64,
            c if c.is_numeric() => 0.56,
            _ => 0.52,
        })
        .sum();
    sum * size * if bold { 1.06 } else { 1.0 }
}

fn seg_width(text: &str, size: f64, bold: bool, letter_spacing: f64) -> f64 {
    measure_text(text, size, bold) + letter_spacing * text.chars().count() as f64
}

fn make_seg(text: &str, run: &Value, d: &TextDefaults) -> TextSeg {
    let size = f(run, "size", d.size).max(1.0);
    let bold = b(run, "bold", d.bold);
    let color = color_or(run, "color", &d.color);
    let text = text.to_string();
    let width = seg_width(&text, size, bold, d.letter_spacing);
    TextSeg {
        text,
        bold,
        italic: b(run, "italic", d.italic),
        underline: b(run, "underline", d.underline),
        color,
        size,
        family: s(run, "family").unwrap_or_else(|| d.family.clone()),
        link: s(run, "link"),
        width,
    }
}

fn push_seg(line: &mut Vec<TextSeg>, seg: TextSeg) {
    if let Some(last) = line.last_mut() {
        if last.bold == seg.bold
            && last.italic == seg.italic
            && last.underline == seg.underline
            && last.color == seg.color
            && (last.size - seg.size).abs() < 0.01
            && last.family == seg.family
        {
            last.text.push_str(&seg.text);
            last.width += seg.width;
            return;
        }
    }
    line.push(seg);
}

/// Lay out paragraphs (rich text runs) into wrapped lines within `box_width`.
pub fn layout_paragraphs(paragraphs: &[Value], box_width: f64, d: &TextDefaults) -> (Vec<TextLine>, f64) {
    let mut lines: Vec<TextLine> = Vec::new();
    let mut y = 0.0;
    let box_width = box_width.max(16.0);
    let mut number = 1usize;

    let finish_line = |current: &mut Vec<TextSeg>, align: &str, line_h: f64, lines: &mut Vec<TextLine>, y: &mut f64| {
        let width: f64 = current.iter().map(|s| s.width).sum();
        lines.push(TextLine { segs: std::mem::take(current), width, height: line_h, y: *y, align: align.to_string() });
        *y += line_h;
    };

    for (p_index, para) in paragraphs.iter().enumerate() {
        let runs = para.get("runs").and_then(Value::as_array).cloned().unwrap_or_default();
        let align = s(para, "align").unwrap_or_else(|| d.align.clone());
        let list = s(para, "list").unwrap_or_else(|| "none".into());
        let line_factor = f(para, "lineHeight", d.line_height).max(0.5);

        // Build the list marker prefix from the first run style.
        let first_run = runs.first().cloned().unwrap_or(Value::Null);
        let marker = match list.as_str() {
            "bullet" => Some("•  ".to_string()),
            "numbered" => {
                let m = format!("{}.  ", number);
                number += 1;
                Some(m)
            }
            _ => None,
        };
        let continuation_prefix = marker.as_ref().map(|m| " ".repeat(m.chars().count()));
        if !marker.as_ref().map(|m| m.starts_with('•')).unwrap_or(false) && list != "numbered" {
            number = 1;
        }

        // Flatten runs into hard-break separated chunks.
        let mut chunks: Vec<Vec<TextSeg>> = vec![Vec::new()];
        for run in &runs {
            let text = run.get("text").and_then(Value::as_str).unwrap_or("");
            let mut parts = text.split('\n');
            if let Some(first) = parts.next() {
                if !first.is_empty() {
                    chunks.last_mut().unwrap().push(make_seg(first, run, d));
                }
            }
            for part in parts {
                chunks.push(Vec::new());
                if !part.is_empty() {
                    chunks.last_mut().unwrap().push(make_seg(part, run, d));
                }
            }
        }

        let mut current: Vec<TextSeg> = Vec::new();
        let mut current_w = 0.0;
        let mut first_line = true;
        let mut line_font = d.size;
        let mut line_h = d.size * line_factor;

        // Prefix for the first line of the paragraph.
        let mut pending_prefix: Option<TextSeg> = None;
        if let Some(m) = &marker {
            let mut seg = make_seg(m, &first_run, d);
            seg.width = seg_width(m, seg.size, seg.bold, d.letter_spacing);
            pending_prefix = Some(seg);
        }

        let ensure_prefix = |current: &mut Vec<TextSeg>, current_w: &mut f64, pending: &mut Option<TextSeg>, first_line: bool, d: &TextDefaults, first_run: &Value| {
            if first_line {
                if let Some(p) = pending.take() {
                    *current_w += p.width;
                    current.push(p);
                }
            } else if let Some(m) = &marker {
                let prefix = continuation_prefix.clone().unwrap_or_default();
                let mut seg = make_seg(&prefix, first_run, d);
                seg.width = seg_width(&prefix, seg.size, seg.bold, d.letter_spacing);
                let _ = m;
                *current_w += seg.width;
                current.push(seg);
            }
        };

        for (c_index, chunk) in chunks.iter().enumerate() {
            if c_index > 0 {
                // Hard break inside the paragraph.
                finish_line(&mut current, &align, line_h, &mut lines, &mut y);
                current_w = 0.0;
                first_line = false;
                line_font = d.size;
                line_h = d.size * line_factor;
            }
            // Tokenize into words while keeping whitespace.
            let mut tokens: Vec<TextSeg> = Vec::new();
            for seg in chunk {
                let mut buf = String::new();
                let mut is_space: Option<bool> = None;
                for ch in seg.text.chars() {
                    let space = ch == ' ' || ch == '\t';
                    if let Some(prev) = is_space {
                        if prev != space && !buf.is_empty() {
                            let mut t = seg.clone();
                            t.width = seg_width(&buf, t.size, t.bold, d.letter_spacing);
                            t.text = std::mem::take(&mut buf);
                            tokens.push(t);
                        }
                    }
                    is_space = Some(space);
                    buf.push(ch);
                }
                if !buf.is_empty() {
                    let mut t = seg.clone();
                    t.width = seg_width(&buf, t.size, t.bold, d.letter_spacing);
                    t.text = buf;
                    tokens.push(t);
                }
            }

            for token in tokens {
                let is_ws = token.text.chars().all(|c| c == ' ' || c == '\t');
                if is_ws && current.is_empty() {
                    continue;
                }
                if !is_ws && !current.is_empty() && current_w + token.width > box_width {
                    finish_line(&mut current, &align, line_h, &mut lines, &mut y);
                    current_w = 0.0;
                    first_line = false;
                    line_font = d.size;
                    line_h = d.size * line_factor;
                }
                if current.is_empty() {
                    ensure_prefix(&mut current, &mut current_w, &mut pending_prefix, first_line, d, &first_run);
                    line_font = line_font.max(token.size);
                    line_h = line_font * line_factor;
                }
                current_w += token.width;
                push_seg(&mut current, token);
            }
        }

        if !current.is_empty() || chunks.len() == 1 && paragraphs.len() == 1 {
            finish_line(&mut current, &align, line_h, &mut lines, &mut y);
        } else if p_index + 1 < paragraphs.len() {
            // Empty paragraph still advances one line.
            y += d.size * line_factor;
        }
    }

    if lines.is_empty() {
        lines.push(TextLine { segs: vec![], width: 0.0, height: d.size * d.line_height, y: 0.0, align: d.align.clone() });
        y = d.size * d.line_height;
    }
    (lines, y)
}

/// Lay out the rich text content of a text object.
pub fn layout_text_object(obj: &Value) -> (Vec<TextLine>, f64) {
    let d = TextDefaults::from_text_object(obj);
    let padding = f(style_of(obj), "padding", 4.0);
    let width = f(obj, "width", 200.0) - padding * 2.0;
    let paragraphs = obj
        .get("content")
        .and_then(|c| c.get("paragraphs"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    layout_paragraphs(&paragraphs, width, &d)
}

/// Plain paragraphs for shape labels and sticky notes.
pub fn plain_paragraphs(text: &str, bold: bool, color: &str, size: f64, family: &str, align: &str) -> Vec<Value> {
    text.split('\n')
        .map(|line| {
            serde_json::json!({
                "runs": [{ "text": line, "bold": bold, "color": color, "size": size, "family": family }],
                "align": align, "list": "none", "lineHeight": 1.3
            })
        })
        .collect()
}

/// Every text string in an object, for Markdown/HTML/plain extracts.
pub fn object_plain_text(obj: &Value) -> Option<String> {
    match kind_of(obj).as_str() {
        "text" => {
            let paragraphs = obj.get("content")?.get("paragraphs")?.as_array()?;
            let mut out = Vec::new();
            for p in paragraphs {
                let line: String = p
                    .get("runs")
                    .and_then(Value::as_array)
                    .map(|runs| runs.iter().filter_map(|r| r.get("text").and_then(Value::as_str)).collect())
                    .unwrap_or_default();
                let prefix = match p.get("list").and_then(Value::as_str) {
                    Some("bullet") => "- ",
                    Some("numbered") => "1. ",
                    _ => "",
                };
                out.push(format!("{prefix}{line}"));
            }
            Some(out.join("\n"))
        }
        "sticky" | "shape" => s(obj, "text").filter(|t| !t.trim().is_empty()),
        _ => None,
    }
}

// ---------------------------------------------------------------------------- images

/// Decode an asset data URL into (mime, bytes).
pub fn decode_asset(req: &ExportRequest, asset_id: &str) -> CoreResult<(String, Vec<u8>)> {
    let asset = req
        .assets
        .get(asset_id)
        .ok_or_else(|| CoreError::new(format!("Embedded asset '{asset_id}' is missing")))?;
    let (mime, bytes) = read_data_url(&asset.data_url)?;
    Ok((mime, bytes))
}

// ---------------------------------------------------------------------------- dispatch

pub fn export_document(req: &ExportRequest) -> CoreResult<ExportResult> {
    let format = req.format.to_ascii_lowercase();
    let path = Path::new(&req.path);
    let warnings: Vec<String> = match format.as_str() {
        "pdf" => pdf_out::write_pdf(req, path)?,
        "pptx" => pptx_out::write_pptx(req, path)?,
        "svg" => vector_out::write_svg(req, path)?,
        "html" => vector_out::write_html(req, path)?,
        "markdown" | "md" => vector_out::write_markdown(req, path)?,
        "json" => export_json(req, path)?,
        other => return Err(CoreError::new(format!("Unsupported export format: {other}"))),
    };
    let bytes = std::fs::metadata(path).map(|m| m.len() as usize).unwrap_or(0);
    Ok(ExportResult { path: req.path.clone(), bytes, format, warnings })
}

fn export_json(req: &ExportRequest, path: &Path) -> CoreResult<Vec<String>> {
    let text = if let Some(json) = &req.document_json {
        json.clone()
    } else {
        let value = serde_json::json!({
            "format": "sketrix", "version": 2, "id": "export", "title": req.title,
            "workspace": "whiteboard", "width": req.pages.first().map(|p| p.width).unwrap_or(1280.0),
            "height": req.pages.first().map(|p| p.height).unwrap_or(720.0),
            "pages": req.pages.iter().map(|p| serde_json::json!({
                "id": p.id, "title": p.title, "background": p.background, "objects": p.objects, "notes": p.notes
            })).collect::<Vec<_>>(),
            "layers": [{ "id": "layer-1", "name": "Layer 1", "visible": true, "locked": false, "opacity": 1.0 }],
            "assets": req.assets
        });
        serde_json::to_string_pretty(&value)?
    };
    atomic_write(path, text.as_bytes())?;
    Ok(vec![])
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn colours_and_hex_helpers() {
        let (r, g, b) = hex_to_rgb("#3366CC");
        assert!((r - 0.2).abs() < 0.01 && (g - 0.4).abs() < 0.01 && (b - 0.8).abs() < 0.01);
        assert_eq!(hex_clean("#abc"), "AABBCC");
        assert_eq!(hex_clean("11223344"), "112233");
        assert_eq!(color_or(&json!({ "fill": "none" }), "fill", "#fff"), "#fff");
    }

    #[test]
    fn geometry_for_common_shapes() {
        match shape_geometry("triangle", 100.0, 80.0, None) {
            Geometry::Polygon(pts) => assert_eq!(pts.len(), 3),
            _ => panic!("expected polygon"),
        }
        match shape_geometry("circle", 100.0, 100.0, None) {
            Geometry::Ellipse => {}
            _ => panic!("expected ellipse"),
        }
        match shape_geometry("star", 100.0, 100.0, None) {
            Geometry::Polygon(pts) => assert_eq!(pts.len(), 10),
            _ => panic!("expected star polygon"),
        }
        assert_eq!(ooxml_preset("roundRect"), "roundRect");
        assert_eq!(ooxml_preset("star"), "star5");
    }

    #[test]
    fn text_layout_wraps_and_handles_lists() {
        let d = TextDefaults {
            family: "Inter".into(),
            size: 16.0,
            color: "#111827".into(),
            bold: false,
            italic: false,
            underline: false,
            align: "left".into(),
            line_height: 1.3,
            letter_spacing: 0.0,
        };
        let paragraphs = vec![
            json!({ "runs": [{ "text": "The quick brown fox jumps over the lazy dog again and again" }], "align": "left", "list": "none", "lineHeight": 1.3 }),
            json!({ "runs": [{ "text": "First", "bold": true }, { "text": " item" }], "align": "left", "list": "bullet", "lineHeight": 1.3 }),
            json!({ "runs": [{ "text": "Numbered" }], "align": "left", "list": "numbered", "lineHeight": 1.3 }),
        ];
        let (lines, height) = layout_paragraphs(&paragraphs, 160.0, &d);
        assert!(lines.len() >= 4, "expected wrapping, got {} lines", lines.len());
        assert!(height > 0.0);
        let bullet_line = lines.iter().find(|l| l.segs.first().map(|s| s.text.starts_with('•')).unwrap_or(false));
        assert!(bullet_line.is_some());
        let numbered = lines.iter().find(|l| l.segs.first().map(|s| s.text.starts_with("1.")).unwrap_or(false));
        assert!(numbered.is_some());
    }
}
