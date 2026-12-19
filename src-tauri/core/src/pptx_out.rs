//! Native PPTX generator.
//!
//! The output is a real Office Open XML presentation: text boxes stay editable,
//! preset shapes keep their geometry and fill/line, ink strokes become custom-geometry
//! freeform shapes, images are embedded pictures, tables are real PowerPoint tables and
//! connectors keep arrow ends. Things PowerPoint cannot represent (for example an SVG
//! encoded picture) fall back to PNG with a warning.

use crate::error::{CoreError, CoreResult};
use crate::export::*;
use crate::fsutil::{atomic_write, escape_xml, now_ms, read_data_url};
use serde_json::Value;
use std::collections::HashMap;
use std::io::{Cursor, Write};
use std::path::Path;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

const EMU: f64 = 9525.0;
const REL_BASE: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
const NS_P: &str = "http://schemas.openxmlformats.org/presentationml/2006/main";
const NS_A: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
const NS_R: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

fn emu(v: f64) -> i64 {
    (v * EMU).round() as i64
}

fn attr(text: &str) -> String {
    escape_xml(text)
}

struct Rels {
    next: usize,
    items: Vec<(String, String, String, bool)>,
}

impl Rels {
    fn new() -> Self {
        Rels { next: 1, items: Vec::new() }
    }
    fn add(&mut self, type_suffix: &str, target: &str) -> String {
        let id = format!("rId{}", self.next);
        self.next += 1;
        self.items.push((id.clone(), format!("{REL_BASE}{type_suffix}"), target.to_string(), false));
        id
    }
    fn add_full(&mut self, type_uri: &str, target: &str, external: bool) -> String {
        let id = format!("rId{}", self.next);
        self.next += 1;
        self.items.push((id.clone(), type_uri.to_string(), target.to_string(), external));
        id
    }
    fn to_xml(&self) -> String {
        let mut out = String::from(
            "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">",
        );
        for (id, ty, target, external) in &self.items {
            out.push_str(&format!(
                "<Relationship Id=\"{}\" Type=\"{}\" Target=\"{}\"{}/>",
                id,
                ty,
                attr(target),
                if *external { " TargetMode=\"External\"" } else { "" }
            ));
        }
        out.push_str("</Relationships>");
        out
    }
}

fn solid_fill(hex: &str, alpha: Option<f64>) -> String {
    let clean = hex_clean(hex);
    match alpha {
        Some(a) if a < 0.995 => format!(
            "<a:solidFill><a:srgbClr val=\"{clean}\"><a:alpha val=\"{}\"/></a:srgbClr></a:solidFill>",
            (a.clamp(0.0, 1.0) * 100000.0).round() as i64
        ),
        _ => format!("<a:solidFill><a:srgbClr val=\"{clean}\"/></a:solidFill>"),
    }
}

fn dash_ooxml(dash: &str) -> &'static str {
    match dash {
        "dashed" => "dash",
        "dotted" => "sysDot",
        _ => "solid",
    }
}

fn xfrm_xml(x: f64, y: f64, w: f64, h: f64, rotation: f64) -> String {
    let rot = ((rotation % 360.0) + 360.0) % 360.0;
    let rot_attr = if rot.abs() > 0.01 { format!(" rot=\"{}\"", (rot * 60000.0).round() as i64) } else { String::new() };
    format!(
        "<a:xfrm{rot_attr}><a:off x=\"{}\" y=\"{}\"/><a:ext cx=\"{}\" cy=\"{}\"/></a:xfrm>",
        emu(x),
        emu(y),
        emu(w).max(1),
        emu(h).max(1)
    )
}

fn line_xml(color: Option<&str>, width_px: f64, opacity: f64, dash: &str, cap: &str, head: bool, tail: bool) -> String {
    let Some(color) = color else {
        return "<a:ln><a:noFill/></a:ln>".to_string();
    };
    let w = emu(width_px.max(0.25)).max(1);
    let mut out = format!("<a:ln w=\"{w}\" cap=\"{cap}\">");
    out.push_str(&solid_fill(color, Some(opacity)));
    out.push_str(&format!("<a:prstDash val=\"{}\"/>", dash_ooxml(dash)));
    if cap == "rnd" {
        out.push_str("<a:round/>");
    }
    if head {
        out.push_str("<a:headEnd type=\"triangle\" w=\"med\" len=\"med\"/>");
    }
    if tail {
        out.push_str("<a:tailEnd type=\"triangle\" w=\"med\" len=\"med\"/>");
    }
    out.push_str("</a:ln>");
    out
}

fn run_props(run: &Value, d: &TextDefaults, link_id: Option<&str>) -> String {
    let size = f(run, "size", d.size).max(1.0);
    let bold = b(run, "bold", d.bold);
    let italic = b(run, "italic", d.italic);
    let underline = b(run, "underline", d.underline);
    let color = color_or(run, "color", &d.color);
    let family = s(run, "family").unwrap_or_else(|| d.family.clone());
    let mut attrs = format!(" lang=\"en-US\" sz=\"{}\" dirty=\"0\"", (size * 75.0).round() as i64);
    if bold {
        attrs.push_str(" b=\"1\"");
    }
    if italic {
        attrs.push_str(" i=\"1\"");
    }
    if underline {
        attrs.push_str(" u=\"sng\"");
    }
    let mut inner = solid_fill(&color, None);
    inner.push_str(&format!("<a:latin typeface=\"{}\"/>", attr(&family)));
    if let Some(rid) = link_id {
        inner.push_str(&format!("<a:hlinkClick r:id=\"{rid}\"/>"));
    }
    format!("<a:rPr{attrs}>{inner}</a:rPr>")
}

fn paragraph_xml(p: &Value, d: &TextDefaults, rels: Option<&mut Rels>) -> String {
    let align = match s(p, "align").unwrap_or_else(|| d.align.clone()).as_str() {
        "center" => "ctr",
        "right" => "r",
        "justify" => "just",
        _ => "l",
    };
    let list = s(p, "list").unwrap_or_else(|| "none".into());
    let line_height = f(p, "lineHeight", d.line_height).max(0.5);
    let mut ppr = format!("<a:pPr algn=\"{align}\">");
    ppr.push_str(&format!("<a:lnSpc><a:spcPct val=\"{}\"/></a:lnSpc>", (line_height * 100000.0).round() as i64));
    match list.as_str() {
        "bullet" => {
            ppr.push_str("<a:buFont typeface=\"Arial\"/><a:buChar char=\"•\"/>");
        }
        "numbered" => {
            ppr.push_str("<a:buFont typeface=\"Arial\"/><a:buAutoNum type=\"arabicPeriod\"/>");
        }
        _ => ppr.push_str("<a:buNone/>"),
    }
    ppr.push_str("</a:pPr>");

    let mut out = String::from("<a:p>");
    out.push_str(&ppr);
    let runs = p.get("runs").and_then(Value::as_array).cloned().unwrap_or_default();
    let mut rels = rels;
    let mut max_size = d.size;
    for run in &runs {
        let text = run.get("text").and_then(Value::as_str).unwrap_or("");
        max_size = max_size.max(f(run, "size", d.size));
        let pieces: Vec<&str> = text.split('\n').collect();
        for (idx, piece) in pieces.iter().enumerate() {
            if idx > 0 {
                out.push_str("<a:br/>");
            }
            if piece.is_empty() {
                continue;
            }
            let link_id = s(run, "link").and_then(|link| rels.as_mut().map(|r| r.add_full(&link, &link, true)));
            out.push_str("<a:r>");
            out.push_str(&run_props(run, d, link_id.as_deref()));
            out.push_str(&format!("<a:t>{}</a:t></a:r>", escape_xml(piece)));
        }
    }
    if runs.is_empty() {
        out.push_str(&format!("<a:endParaRPr lang=\"en-US\" sz=\"{}\"/>", (max_size * 75.0).round() as i64));
    }
    out.push_str("</a:p>");
    out
}

#[allow(clippy::too_many_arguments)]
fn tx_body(
    paragraphs: &[Value],
    d: &TextDefaults,
    anchor: &str,
    insets: (f64, f64, f64, f64),
    rels: Option<&mut Rels>,
) -> String {
    let (l, t, r, btm) = insets;
    let mut out = format!(
        "<p:txBody><a:bodyPr wrap=\"square\" lIns=\"{}\" tIns=\"{}\" rIns=\"{}\" bIns=\"{}\" anchor=\"{anchor}\" rtlCol=\"0\"><a:noAutofit/></a:bodyPr><a:lstStyle/>",
        emu(l).max(0),
        emu(t).max(0),
        emu(r).max(0),
        emu(btm).max(0)
    );
    let mut rels = rels;
    for p in paragraphs {
        out.push_str(&paragraph_xml(p, d, rels.as_deref_mut()));
    }
    if paragraphs.is_empty() {
        out.push_str("<a:p><a:endParaRPr lang=\"en-US\"/></a:p>");
    }
    out.push_str("</p:txBody>");
    out
}

fn custom_geom_path(points: &[(f64, f64)], w: f64, h: f64, close: bool, path_fill: &str) -> String {
    let pw = emu(w).max(1);
    let ph = emu(h).max(1);
    let mut out = format!(
        "<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l=\"0\" t=\"0\" r=\"r\" b=\"b\"/><a:pathLst><a:path w=\"{pw}\" h=\"{ph}\"{}>",
        if path_fill == "none" { " fill=\"none\"" } else { "" }
    );
    let mut wrote = false;
    for (px, py) in points.iter() {
        if !wrote {
            out.push_str(&format!(
                "<a:moveTo><a:pt x=\"{}\" y=\"{}\"/></a:moveTo>",
                emu(px.clamp(0.0, w.max(0.0))),
                emu(py.clamp(0.0, h.max(0.0)))
            ));
            wrote = true;
        } else {
            out.push_str(&format!(
                "<a:lnTo><a:pt x=\"{}\" y=\"{}\"/></a:lnTo>",
                emu(px.clamp(0.0, w.max(0.0))),
                emu(py.clamp(0.0, h.max(0.0)))
            ));
        }
    }
    if close {
        out.push_str("<a:close/>");
    }
    out.push_str("</a:path></a:pathLst></a:custGeom>");
    out
}

fn connector_points(obj: &Value) -> Vec<(f64, f64)> {
    let start = obj.get("start").cloned().unwrap_or(Value::Null);
    let end = obj.get("end").cloned().unwrap_or(Value::Null);
    let sx = f(&start, "x", 0.0);
    let sy = f(&start, "y", 0.0);
    let ex = f(&end, "x", 0.0);
    let ey = f(&end, "y", 0.0);
    match s(obj, "routing").unwrap_or_else(|| "straight".into()).as_str() {
        "elbow" => vec![(sx, sy), (ex, sy), (ex, ey)],
        "curved" => {
            let c1 = (sx + (ex - sx) * 0.5, sy);
            let c2 = (ex - (ex - sx) * 0.5, ey);
            (0..=24)
                .map(|i| {
                    let t = i as f64 / 24.0;
                    let u = 1.0 - t;
                    (
                        u * u * u * sx + 3.0 * u * u * t * c1.0 + 3.0 * u * t * t * c2.0 + t * t * t * ex,
                        u * u * u * sy + 3.0 * u * u * t * c1.1 + 3.0 * u * t * t * c2.1 + t * t * t * ey,
                    )
                })
                .collect()
        }
        _ => vec![(sx, sy), (ex, ey)],
    }
}

struct MediaItem {
    file_name: String,
    bytes: Vec<u8>,
}

struct PptxBuilder<'a> {
    req: &'a ExportRequest,
    next_id: usize,
    media_by_asset: HashMap<String, String>,
    media_files: Vec<MediaItem>,
    notes_slides: Vec<(usize, String, String)>, // slide index, notes text, notes slide file name
    warnings: Vec<String>,
}

impl<'a> PptxBuilder<'a> {
    fn id(&mut self) -> usize {
        self.next_id += 1;
        self.next_id
    }

    fn image_media(&mut self, asset_id: &str) -> Option<String> {
        if let Some(name) = self.media_by_asset.get(asset_id) {
            return Some(name.clone());
        }
        let asset = self.req.assets.get(asset_id)?;
        let (_mime, bytes) = match read_data_url(&asset.data_url) {
            Ok(v) => v,
            Err(err) => {
                self.warnings.push(format!("Image asset '{asset_id}' could not be decoded: {err}"));
                return None;
            }
        };
        let lower_mime = asset.mime.to_ascii_lowercase();
        let (ext, data) = match lower_mime.as_str() {
            "image/png" => ("png", bytes),
            "image/jpeg" | "image/jpg" => ("jpeg", bytes),
            "image/gif" => ("gif", bytes),
            _ => match image::load_from_memory(&bytes) {
                Ok(img) => {
                    let mut cursor = Cursor::new(Vec::new());
                    match img.write_to(&mut cursor, image::ImageFormat::Png) {
                        Ok(_) => ("png", cursor.into_inner()),
                        Err(_) => return None,
                    }
                }
                Err(_) => {
                    self.warnings.push(format!(
                        "Image asset '{asset_id}' could not be converted to a PowerPoint-compatible format."
                    ));
                    return None;
                }
            },
        };
        let file_name = format!("image{}.{}", self.media_files.len() + 1, ext);
        self.media_by_asset.insert(asset_id.to_string(), file_name.clone());
        self.media_files.push(MediaItem { file_name: file_name.clone(), bytes: data });
        Some(file_name)
    }

    fn shape_xml(&mut self, obj: &Value, shape_kind: &str, fill: Option<&str>, fill_alpha: f64, geometry_override: Option<&str>) -> String {
        let (x, y, w, h) = bounds_of(obj);
        let rot = f(obj, "rotation", 0.0);
        let obj_alpha = f(obj, "opacity", 1.0).clamp(0.0, 1.0);
        let st = style_of(obj).clone();
        let stroke = optional_color(&st, "stroke");
        let stroke_w = f(&st, "strokeWidth", 2.0);
        let stroke_alpha = f(&st, "opacity", 1.0).clamp(0.0, 1.0) * obj_alpha;
        let dash = dash_of(&st);
        let id = self.id();
        let label = s(obj, "text").filter(|t| !t.trim().is_empty());
        let is_freeform = shape_kind == "freeform";

        let mut out = format!(
            "<p:sp><p:nvSpPr><p:cNvPr id=\"{id}\" name=\"{}\"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>",
            attr(&format!("{} {id}", if is_freeform { "Freeform" } else { "Shape" }))
        );
        out.push_str(&xfrm_xml(x, y, w, h, rot));
        let preset_override = geometry_override.map(str::to_string);
        if is_freeform {
            let pts: Vec<(f64, f64)> = points_of(obj);
            let close = pts.len() >= 3;
            if close {
                out.push_str(&custom_geom_path(&pts, w, h, true, "norm"));
            } else if pts.len() >= 2 {
                out.push_str(&custom_geom_path(&pts, w, h, false, "none"));
            } else {
                out.push_str("<a:prstGeom prst=\"rect\"><a:avLst/></a:prstGeom>");
            }
        } else {
            let preset = preset_override.as_deref().unwrap_or_else(|| ooxml_preset(shape_kind));
            out.push_str(&format!("<a:prstGeom prst=\"{preset}\"><a:avLst/></a:prstGeom>"));
        }
        match fill {
            Some(hex) => out.push_str(&solid_fill(hex, Some(fill_alpha * obj_alpha))),
            None => out.push_str("<a:noFill/>"),
        }
        out.push_str(&line_xml(stroke.as_deref(), stroke_w, stroke_alpha, &dash, "rnd", false, false));
        out.push_str("</p:spPr>");
        if let Some(text) = label {
            let size = 14.0;
            let d = TextDefaults {
                family: "Inter".into(),
                size,
                color: "#111827".into(),
                bold: false,
                italic: false,
                underline: false,
                align: "center".into(),
                line_height: 1.25,
                letter_spacing: 0.0,
            };
            let paragraphs = plain_paragraphs(&text, false, &d.color, size, &d.family, "center");
            out.push_str(&tx_body(&paragraphs, &d, "ctr", (8.0, 6.0, 8.0, 6.0), None));
        }
        out.push_str("</p:sp>");
        out
    }

    fn text_xml(&mut self, obj: &Value, rels: &mut Rels) -> String {
        let (x, y, w, h) = bounds_of(obj);
        let rot = f(obj, "rotation", 0.0);
        let obj_alpha = f(obj, "opacity", 1.0).clamp(0.0, 1.0);
        let st = style_of(obj).clone();
        let d = TextDefaults::from_text_object(obj);
        let padding = f(&st, "padding", 4.0);
        let bg = optional_color(&st, "backgroundColor");
        let id = self.id();
        let mut out = format!(
            "<p:sp><p:nvSpPr><p:cNvPr id=\"{id}\" name=\"{}\"/><p:cNvSpPr txBox=\"1\"/><p:nvPr/></p:nvSpPr><p:spPr>",
            attr(&format!("TextBox {id}"))
        );
        out.push_str(&xfrm_xml(x, y, w, h, rot));
        out.push_str("<a:prstGeom prst=\"rect\"><a:avLst/></a:prstGeom>");
        match &bg {
            Some(hex) => out.push_str(&solid_fill(hex, Some(obj_alpha))),
            None => out.push_str("<a:noFill/>"),
        }
        out.push_str("<a:ln><a:noFill/></a:ln></p:spPr>");
        let paragraphs = obj
            .get("content")
            .and_then(|c| c.get("paragraphs"))
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        out.push_str(&tx_body(&paragraphs, &d, "t", (padding, padding, padding, padding), Some(rels)));
        out.push_str("</p:sp>");
        out
    }

    fn sticky_xml(&mut self, obj: &Value) -> String {
        let (x, y, w, h) = bounds_of(obj);
        let rot = f(obj, "rotation", 0.0);
        let obj_alpha = f(obj, "opacity", 1.0).clamp(0.0, 1.0);
        let st = style_of(obj).clone();
        let fill = color_or(&st, "fill", "#FEF3C7");
        let color = color_or(&st, "textColor", "#1F2937");
        let size = f(&st, "fontSize", 16.0);
        let family = s(&st, "fontFamily").unwrap_or_else(|| "Inter".into());
        let id = self.id();
        let mut out = format!(
            "<p:sp><p:nvSpPr><p:cNvPr id=\"{id}\" name=\"{}\"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>{}",
            attr(&format!("Sticky Note {id}")),
            xfrm_xml(x, y, w, h, rot)
        );
        out.push_str("<a:prstGeom prst=\"roundRect\"><a:avLst><a:gd name=\"adj\" fmla=\"val 6000\"/></a:avLst></a:prstGeom>");
        out.push_str(&solid_fill(&fill, Some(obj_alpha)));
        out.push_str("<a:ln><a:noFill/></a:ln></p:spPr>");
        let d = TextDefaults {
            family: family.clone(),
            size,
            color,
            bold: false,
            italic: false,
            underline: false,
            align: "left".into(),
            line_height: 1.3,
            letter_spacing: 0.0,
        };
        let paragraphs = plain_paragraphs(&s(obj, "text").unwrap_or_default(), false, &d.color, size, &family, "left");
        out.push_str(&tx_body(&paragraphs, &d, "t", (12.0, 12.0, 12.0, 12.0), None));
        out.push_str("</p:sp>");
        out
    }

    fn stroke_xml(&mut self, obj: &Value) -> String {
        let (x, y, w, h) = bounds_of(obj);
        let pts = points_of(obj);
        if pts.len() < 2 {
            return String::new();
        }
        let st = style_of(obj).clone();
        let color = color_or(&st, "color", "#111827");
        let width = f(&st, "width", 2.0).max(0.5);
        let opacity = f(&st, "opacity", 1.0).clamp(0.0, 1.0) * f(obj, "opacity", 1.0).clamp(0.0, 1.0);
        let dash = dash_of(&st);
        let id = self.id();
        let local: Vec<(f64, f64)> = pts.iter().map(|(px, py)| (px - x, py - y)).collect();
        let mut out = format!(
            "<p:sp><p:nvSpPr><p:cNvPr id=\"{id}\" name=\"{}\"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>",
            attr(&format!("Ink {id}"))
        );
        out.push_str(&xfrm_xml(x, y, w.max(0.5), h.max(0.5), 0.0));
        out.push_str(&custom_geom_path(&local, w.max(0.5), h.max(0.5), false, "none"));
        out.push_str("<a:noFill/>");
        out.push_str(&line_xml(Some(&color), width, opacity, &dash, "rnd", false, false));
        out.push_str("</p:spPr></p:sp>");
        out
    }

    fn connector_xml(&mut self, obj: &Value, rels: &mut Rels) -> String {
        let _ = rels;
        let st = style_of(obj).clone();
        let color = color_or(&st, "color", "#111827");
        let width = f(&st, "width", 2.0).max(0.5);
        let opacity = f(&st, "opacity", 1.0).clamp(0.0, 1.0) * f(obj, "opacity", 1.0).clamp(0.0, 1.0);
        let dash = dash_of(&st);
        let arrow_start = b(obj, "arrowStart", false);
        let arrow_end = b(obj, "arrowEnd", true);
        let routing = s(obj, "routing").unwrap_or_else(|| "straight".into());
        let pts = connector_points(obj);
        if pts.len() < 2 {
            return String::new();
        }
        let id = self.id();
        if routing == "straight" {
            let (sx, sy) = pts[0];
            let (ex, ey) = pts[pts.len() - 1];
            let min_x = sx.min(ex);
            let min_y = sy.min(ey);
            let dx = (ex - sx).abs();
            let dy = (ey - sy).abs();
            let mut flip = String::new();
            if ex < sx {
                flip.push_str(" flipH=\"1\"");
            }
            if ey < sy {
                flip.push_str(" flipV=\"1\"");
            }
            let mut out = format!(
                "<p:cxnSp><p:nvCxnSpPr><p:cNvPr id=\"{id}\" name=\"{}\"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr><p:spPr>",
                attr(&format!("Connector {id}"))
            );
            out.push_str(&format!(
                "<a:xfrm{flip}><a:off x=\"{}\" y=\"{}\"/><a:ext cx=\"{}\" cy=\"{}\"/></a:xfrm>",
                emu(min_x),
                emu(min_y),
                emu(dx).max(1),
                emu(dy).max(1)
            ));
            out.push_str("<a:prstGeom prst=\"line\"><a:avLst/></a:prstGeom>");
            out.push_str(&line_xml(Some(&color), width, opacity, &dash, "rnd", arrow_start, arrow_end));
            out.push_str("</p:spPr></p:cxnSp>");
            return out;
        }
        // Elbow and curved connectors become open freeform paths.
        let min_x = pts.iter().map(|p| p.0).fold(f64::MAX, f64::min);
        let min_y = pts.iter().map(|p| p.1).fold(f64::MAX, f64::min);
        let max_x = pts.iter().map(|p| p.0).fold(f64::MIN, f64::max);
        let max_y = pts.iter().map(|p| p.1).fold(f64::MIN, f64::max);
        let w = (max_x - min_x).max(0.5);
        let h = (max_y - min_y).max(0.5);
        let local: Vec<(f64, f64)> = pts.iter().map(|(px, py)| (px - min_x, py - min_y)).collect();
        let mut out = format!(
            "<p:sp><p:nvSpPr><p:cNvPr id=\"{id}\" name=\"{}\"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>",
            attr(&format!("Connector {id}"))
        );
        out.push_str(&xfrm_xml(min_x, min_y, w, h, 0.0));
        out.push_str(&custom_geom_path(&local, w, h, false, "none"));
        out.push_str("<a:noFill/>");
        out.push_str(&line_xml(Some(&color), width, opacity, &dash, "rnd", arrow_start, arrow_end));
        out.push_str("</p:spPr></p:sp>");
        out
    }

    fn image_xml(&mut self, obj: &Value, rels: &mut Rels) -> String {
        let (x, y, w, h) = bounds_of(obj);
        let rot = f(obj, "rotation", 0.0);
        let opacity = f(obj, "opacity", 1.0).clamp(0.0, 1.0);
        let asset_id = s(obj, "assetId").unwrap_or_default();
        let Some(media) = self.image_media(&asset_id) else {
            self.warnings.push(format!("Image asset '{asset_id}' is missing and was skipped"));
            return String::new();
        };
        let rid = rels.add("image", &format!("../media/{media}"));
        let mask = s(obj, "mask").unwrap_or_else(|| "none".into());
        let geom = match mask.as_str() {
            "circle" => "ellipse",
            "rounded" => "roundRect",
            _ => "rect",
        };
        let id = self.id();
        let mut out = format!(
            "<p:pic><p:nvPicPr><p:cNvPr id=\"{id}\" name=\"{}\"/><p:cNvPicPr><a:picLocks noChangeAspect=\"1\"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>",
            attr(&format!("Picture {id}"))
        );
        let mut blip_attrs = format!(" r:embed=\"{rid}\"");
        if opacity < 0.995 {
            blip_attrs.push_str(&format!("><a:alphaModFix amt=\"{}\"/></a:blip>", (opacity * 100000.0).round() as i64));
            out.push_str(&format!("<p:blipFill><a:blip{blip_attrs}"));
        } else {
            out.push_str(&format!("<p:blipFill><a:blip{blip_attrs}/>"));
        }
        if let Some(crop) = obj.get("crop").and_then(Value::as_object) {
            let cx = crop.get("x").and_then(Value::as_f64).unwrap_or(0.0).clamp(0.0, 1.0);
            let cy = crop.get("y").and_then(Value::as_f64).unwrap_or(0.0).clamp(0.0, 1.0);
            let cw = crop.get("width").and_then(Value::as_f64).unwrap_or(1.0).clamp(0.0, 1.0);
            let ch = crop.get("height").and_then(Value::as_f64).unwrap_or(1.0).clamp(0.0, 1.0);
            out.push_str(&format!(
                "<a:srcRect l=\"{}\" t=\"{}\" r=\"{}\" b=\"{}\"/>",
                (cx * 100000.0).round() as i64,
                (cy * 100000.0).round() as i64,
                ((1.0 - cx - cw).max(0.0) * 100000.0).round() as i64,
                ((1.0 - cy - ch).max(0.0) * 100000.0).round() as i64
            ));
        }
        out.push_str("<a:stretch><a:fillRect/></a:stretch></p:blipFill>");
        out.push_str("<p:spPr>");
        out.push_str(&xfrm_xml(x, y, w, h, rot));
        out.push_str(&format!("<a:prstGeom prst=\"{geom}\"><a:avLst/></a:prstGeom></p:spPr></p:pic>"));
        out
    }

    fn table_xml(&mut self, obj: &Value) -> String {
        let (x, y, w, h) = bounds_of(obj);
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
            return String::new();
        }
        let st = style_of(obj).clone();
        let cols = rows.iter().map(Vec::len).max().unwrap_or(1).max(1);
        let row_count = rows.len();
        let col_w = w / cols as f64;
        let row_h = h / row_count as f64;
        let border = color_or(&st, "borderColor", "#D4D4D8");
        let header_fill = color_or(&st, "headerFill", "#F4F4F5");
        let cell_fill = color_or(&st, "cellFill", "#FFFFFF");
        let text_color = color_or(&st, "textColor", "#111827");
        let font_size = f(&st, "fontSize", 14.0);
        let family = s(&st, "fontFamily").unwrap_or_else(|| "Inter".into());
        let id = self.id();
        let mut out = format!(
            "<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id=\"{id}\" name=\"{}\"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp=\"1\"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>",
            attr(&format!("Table {id}"))
        );
        out.push_str(&format!(
            "<p:xfrm><a:off x=\"{}\" y=\"{}\"/><a:ext cx=\"{}\" cy=\"{}\"/></p:xfrm>",
            emu(x),
            emu(y),
            emu(w).max(1),
            emu(h).max(1)
        ));
        out.push_str("<a:graphic><a:graphicData uri=\"http://schemas.openxmlformats.org/drawingml/2006/table\"><a:tbl><a:tblPr firstRow=\"1\" bandRow=\"1\"/><a:tblGrid>");
        for _ in 0..cols {
            out.push_str(&format!("<a:gridCol w=\"{}\"/>", emu(col_w).max(1)));
        }
        out.push_str("</a:tblGrid>");
        let border_ln = |tag: &str| -> String {
            format!("<a:{tag} w=\"9525\" cap=\"flat\" cmpd=\"sng\" algn=\"ctr\"><a:solidFill><a:srgbClr val=\"{}\"/></a:solidFill><a:prstDash val=\"solid\"/></a:{tag}>", hex_clean(&border))
        };
        for (r, row) in rows.iter().enumerate() {
            out.push_str(&format!("<a:tr h=\"{}\">", emu(row_h).max(1)));
            for col in 0..cols {
                let fill = if r == 0 { &header_fill } else { &cell_fill };
                let text = row.get(col).map(String::as_str).unwrap_or("");
                out.push_str("<a:tc><a:txBody><a:bodyPr/><a:lstStyle/>");
                if text.is_empty() {
                    out.push_str("<a:p><a:endParaRPr lang=\"en-US\"/></a:p>");
                } else {
                    for line in text.split('\n') {
                        let bold = if r == 0 { " b=\"1\"" } else { "" };
                        out.push_str(&format!(
                            "<a:p><a:r><a:rPr lang=\"en-US\" sz=\"{}\"{bold} dirty=\"0\">{}</a:rPr><a:t>{}</a:t></a:r></a:p>",
                            (font_size * 75.0).round() as i64,
                            solid_fill(&text_color, None),
                            escape_xml(line)
                        ));
                    }
                }
                out.push_str("</a:txBody><a:tcPr marL=\"68580\" marR=\"68580\" marT=\"34290\" marB=\"34290\" anchor=\"ctr\">");
                out.push_str(&solid_fill(fill, None));
                out.push_str(&border_ln("lnL"));
                out.push_str(&border_ln("lnR"));
                out.push_str(&border_ln("lnT"));
                out.push_str(&border_ln("lnB"));
                out.push_str("</a:tcPr></a:tc>");
            }
            out.push_str("</a:tr>");
        }
        out.push_str("</a:tbl></a:graphicData></a:graphic></p:graphicFrame>");
        let _ = family;
        out
    }

    fn object_xml(&mut self, obj: &Value, rels: &mut Rels) -> String {
        match kind_of(obj).as_str() {
            "shape" => {
                let shape_kind = s(obj, "shape").unwrap_or_else(|| "rectangle".into());
                let st = style_of(obj).clone();
                let fill = optional_color(&st, "fill");
                let fill_alpha = f(&st, "fillOpacity", 1.0);
                self.shape_xml(obj, &shape_kind, fill.as_deref(), fill_alpha, None)
            }
            "text" => self.text_xml(obj, rels),
            "sticky" => self.sticky_xml(obj),
            "stroke" => self.stroke_xml(obj),
            "connector" => self.connector_xml(obj, rels),
            "image" => self.image_xml(obj, rels),
            "table" => self.table_xml(obj),
            other => {
                self.warnings.push(format!("PPTX export skipped unsupported object type '{other}'"));
                String::new()
            }
        }
    }
}

fn xml_header() -> &'static str {
    "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n"
}

fn group_tree_open() -> &'static str {
    "<p:spTree><p:nvGrpSpPr><p:cNvPr id=\"1\" name=\"\"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x=\"0\" y=\"0\"/><a:ext cx=\"0\" cy=\"0\"/><a:chOff x=\"0\" y=\"0\"/><a:chExt cx=\"0\" cy=\"0\"/></a:xfrm></p:grpSpPr>"
}

fn theme_xml() -> String {
    format!(
        "{}{}",
        xml_header(),
        r#"<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Sketrix"><a:themeElements><a:clrScheme name="Sketrix"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="1F2937"/></a:dk2><a:lt2><a:srgbClr val="F3F4F6"/></a:lt2><a:accent1><a:srgbClr val="2563EB"/></a:accent1><a:accent2><a:srgbClr val="0F766E"/></a:accent2><a:accent3><a:srgbClr val="B45309"/></a:accent3><a:accent4><a:srgbClr val="7C3AED"/></a:accent4><a:accent5><a:srgbClr val="BE123C"/></a:accent5><a:accent6><a:srgbClr val="4D7C0F"/></a:accent6><a:hlink><a:srgbClr val="2563EB"/></a:hlink><a:folHlink><a:srgbClr val="7C3AED"/></a:folHlink></a:clrScheme><a:fontScheme name="Sketrix"><a:majorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme><a:fmtScheme name="Sketrix"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"><a:tint val="50000"/></a:schemeClr></a:solidFill><a:solidFill><a:schemeClr val="phClr"><a:shade val="50000"/></a:schemeClr></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="9525" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln><a:ln w="19050" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln><a:ln w="28575" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"><a:tint val="50000"/></a:schemeClr></a:solidFill><a:solidFill><a:schemeClr val="phClr"><a:shade val="50000"/></a:schemeClr></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>"#
    )
}

fn slide_master_xml() -> String {
    format!(
        "{}{}",
        xml_header(),
        format!(
            r#"<p:sldMaster xmlns:a="{NS_A}" xmlns:r="{NS_R}" xmlns:p="{NS_P}"><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>{}</p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle><a:lvl1pPr algn="l"><a:defRPr sz="4400"/></a:lvl1pPr></p:titleStyle><p:bodyStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:bodyStyle><p:otherStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:otherStyle></p:txStyles></p:sldMaster>"#,
            format!("{}</p:spTree>", group_tree_open())
        )
    )
}

fn slide_layout_xml() -> String {
    format!(
        "{}{}",
        xml_header(),
        format!(
            r#"<p:sldLayout xmlns:a="{NS_A}" xmlns:r="{NS_R}" xmlns:p="{NS_P}" type="blank" preserve="1"><p:cSld name="Blank">{}</p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>"#,
            format!("{}</p:spTree>", group_tree_open())
        )
    )
}

fn notes_master_xml() -> String {
    format!(
        "{}{}",
        xml_header(),
        format!(
            r#"<p:notesMaster xmlns:a="{NS_A}" xmlns:r="{NS_R}" xmlns:p="{NS_P}"><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>{}</p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/></p:notesMaster>"#,
            format!("{}</p:spTree>", group_tree_open())
        )
    )
}

fn notes_slide_xml(notes: &str) -> String {
    let mut body = String::new();
    for line in notes.split('\n') {
        body.push_str("<a:p><a:r><a:rPr lang=\"en-US\" dirty=\"0\"/><a:t>");
        body.push_str(&escape_xml(line));
        body.push_str("</a:t></a:r></a:p>");
    }
    if notes.is_empty() {
        body.push_str("<a:p><a:endParaRPr lang=\"en-US\"/></a:p>");
    }
    format!(
        "{}{}",
        xml_header(),
        format!(
            r#"<p:notes xmlns:a="{NS_A}" xmlns:r="{NS_R}" xmlns:p="{NS_P}"><p:cSld>{}<p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide Image Placeholder 1"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes Placeholder 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>{body}</p:txBody></p:sp></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>"#,
            group_tree_open()
        )
    )
}

pub fn write_pptx(req: &ExportRequest, path: &Path) -> CoreResult<Vec<String>> {
    if req.pages.is_empty() {
        return Err(CoreError::new("There are no slides to export"));
    }
    let emu_w = emu(req.pages[0].width).max(914400);
    let emu_h = emu(req.pages[0].height).max(914400);
    let mut builder = PptxBuilder {
        req,
        next_id: 1,
        media_by_asset: HashMap::new(),
        media_files: Vec::new(),
        notes_slides: Vec::new(),
        warnings: Vec::new(),
    };

    // Fixed relationships in presentation.xml.
    let mut pres_rels = Rels::new();
    let master_rid = pres_rels.add("slideMaster", "slideMasters/slideMaster1.xml");
    let notes_master_rid = pres_rels.add("notesMaster", "notesMasters/notesMaster1.xml");

    struct SlideOutput {
        xml: String,
        rels: Rels,
    }
    let mut slides: Vec<SlideOutput> = Vec::new();
    let mut notes_files: Vec<(String, String)> = Vec::new();

    for (slide_index, page) in req.pages.iter().enumerate() {
        let mut rels = Rels::new();
        rels.add("slideLayout", "../slideLayouts/slideLayout1.xml");

        // Notes slide relationship (files are generated after the slide content).
        let notes_text = page.notes.clone().unwrap_or_default();
        let has_notes = req.options.include_notes && !notes_text.trim().is_empty();
        let notes_name = format!("notesSlide{}.xml", slide_index + 1);
        if has_notes {
            rels.add("notesSlide", &format!("../notesSlides/{notes_name}"));
        }

        let mut body = String::new();
        let bg_color = optional_color(&page.background, "color");
        let mut bg_xml = String::new();
        if req.options.include_background {
            if let Some(color) = bg_color {
                if color != "transparent" {
                    bg_xml = format!("<p:bg><p:bgPr>{}</p:bgPr></p:bg>", solid_fill(&color, None));
                }
            }
        }
        // PDF-annotation pages: embed the rasterized page as a full-slide picture first.
        if let Some(pdf_bg) = &page.pdf_background {
            let assets_key = "__pdf_background__";
            // Register a temporary asset so the picture builder can resolve it.
            let mut tmp = pdf_bg.clone();
            // Reuse image_media by constructing a data-url-backed picture directly.
            let pic = pdf_picture_xml(&mut builder, &mut rels, pdf_bg, page.width, page.height, assets_key);
            let _ = &mut tmp;
            if let Some(pic) = pic {
                body.push_str(&pic);
            }
        }
        for obj in &page.objects {
            body.push_str(&builder.object_xml(obj, &mut rels));
        }

        let slide_xml = format!(
            "{}{}",
            xml_header(),
            format!(
                r#"<p:sld xmlns:a="{NS_A}" xmlns:r="{NS_R}" xmlns:p="{NS_P}"><p:cSld>{bg_xml}{}{body}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>"#,
                group_tree_open()
            )
        );

        if has_notes {
            notes_files.push((notes_name.clone(), notes_slide_xml(&notes_text)));
        }
        slides.push(SlideOutput { xml: slide_xml, rels });
    }

    // presentation.xml
    let mut sld_ids = String::new();
    let mut slide_rids: Vec<String> = Vec::new();
    for i in 0..slides.len() {
        let rid = pres_rels.add("slide", &format!("slides/slide{}.xml", i + 1));
        slide_rids.push(rid.clone());
        sld_ids.push_str(&format!("<p:sldId id=\"{}\" r:id=\"{rid}\"/>", 256 + i));
    }
    let presentation_xml = format!(
        "{}{}",
        xml_header(),
        format!(
            r#"<p:presentation xmlns:a="{NS_A}" xmlns:r="{NS_R}" xmlns:p="{NS_P}" saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="{master_rid}"/></p:sldMasterIdLst><p:notesMasterIdLst><p:notesMasterId id="2147483650" r:id="{notes_master_rid}"/></p:notesMasterIdLst><p:sldIdLst>{sld_ids}</p:sldIdLst><p:sldSz cx="{emu_w}" cy="{emu_h}"/><p:notesSz cx="{w}" cy="{h}"/><p:defaultTextStyle><a:defPPr><a:defRPr lang="en-US"/></a:defPPr></p:defaultTextStyle></p:presentation>"#,
            w = "6858000",
            h = "9144000"
        )
    );

    let mut master_rels = Rels::new();
    master_rels.add("slideLayout", "../slideLayouts/slideLayout1.xml");
    master_rels.add("theme", "../theme/theme1.xml");
    let mut layout_rels = Rels::new();
    layout_rels.add("slideMaster", "../slideMasters/slideMaster1.xml");
    let mut notes_master_rels = Rels::new();
    notes_master_rels.add("theme", "../theme/theme1.xml");

    let core_xml = format!(
        "{}<cp:coreProperties xmlns:cp=\"http://schemas.openxmlformats.org/package/2006/metadata/core-properties\" xmlns:dc=\"http://purl.org/dc/elements/1.1/\" xmlns:dcterms=\"http://purl.org/dc/terms/\" xmlns:dcmitype=\"http://purl.org/dc/dcmitype/\" xmlns:xsi=\"http://www.w3.org/2001/XMLSchema-instance\"><dc:title>{}</dc:title><dc:creator>Sketrix</dc:creator><cp:lastModifiedBy>Sketrix</cp:lastModifiedBy><dcterms:created xsi:type=\"dcterms:W3CDTF\">2026-01-01T00:00:00Z</dcterms:created><dcterms:modified xsi:type=\"dcterms:W3CDTF\">2026-01-01T00:00:00Z</dcterms:modified></cp:coreProperties>",
        xml_header(),
        escape_xml(&req.title)
    );
    let app_xml = format!(
        "{}<Properties xmlns=\"http://schemas.openxmlformats.org/officeDocument/2006/extended-properties\" xmlns:vt=\"http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes\"><Application>Sketrix</Application><Slides>{}</Slides><Notes>{}</Notes><PresentationFormat>Custom</PresentationFormat></Properties>",
        xml_header(),
        slides.len(),
        notes_files.len()
    );

    // [Content_Types].xml
    let mut ct = String::from(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Default Extension=\"png\" ContentType=\"image/png\"/><Default Extension=\"jpeg\" ContentType=\"image/jpeg\"/><Default Extension=\"jpg\" ContentType=\"image/jpeg\"/><Default Extension=\"gif\" ContentType=\"image/gif\"/><Override PartName=\"/ppt/presentation.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml\"/><Override PartName=\"/ppt/slideMasters/slideMaster1.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml\"/><Override PartName=\"/ppt/slideLayouts/slideLayout1.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml\"/><Override PartName=\"/ppt/theme/theme1.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.theme+xml\"/><Override PartName=\"/ppt/notesMasters/notesMaster1.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.presentationml.notesMaster+xml\"/><Override PartName=\"/docProps/core.xml\" ContentType=\"application/vnd.openxmlformats-package.core-properties+xml\"/><Override PartName=\"/docProps/app.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.extended-properties+xml\"/>",
    );
    for i in 0..slides.len() {
        ct.push_str(&format!(
            "<Override PartName=\"/ppt/slides/slide{}.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.presentationml.slide+xml\"/>",
            i + 1
        ));
    }
    for (name, _) in &notes_files {
        ct.push_str(&format!(
            "<Override PartName=\"/ppt/notesSlides/{name}\" ContentType=\"application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml\"/>"
        ));
    }
    ct.push_str("</Types>");

    let mut root_rels = Rels::new();
    root_rels.add_full(&format!("{REL_BASE}officeDocument"), "ppt/presentation.xml", false);
    root_rels.add_full(
        "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties",
        "docProps/core.xml",
        false,
    );
    root_rels.add_full(&format!("{REL_BASE}extended-properties"), "docProps/app.xml", false);

    // Assemble the package.
    let mut files: Vec<(String, Vec<u8>)> = Vec::new();
    let mut push = |name: &str, text: String| files.push((name.to_string(), text.into_bytes()));
    push("[Content_Types].xml", ct);
    push("_rels/.rels", root_rels.to_xml());
    push("docProps/core.xml", core_xml);
    push("docProps/app.xml", app_xml);
    push("ppt/presentation.xml", presentation_xml);
    push("ppt/_rels/presentation.xml.rels", pres_rels.to_xml());
    push("ppt/theme/theme1.xml", theme_xml());
    push("ppt/slideMasters/slideMaster1.xml", slide_master_xml());
    push("ppt/slideMasters/_rels/slideMaster1.xml.rels", master_rels.to_xml());
    push("ppt/slideLayouts/slideLayout1.xml", slide_layout_xml());
    push("ppt/slideLayouts/_rels/slideLayout1.xml.rels", layout_rels.to_xml());
    push("ppt/notesMasters/notesMaster1.xml", notes_master_xml());
    push("ppt/notesMasters/_rels/notesMaster1.xml.rels", notes_master_rels.to_xml());
    for (i, slide) in slides.iter().enumerate() {
        push(&format!("ppt/slides/slide{}.xml", i + 1), slide.xml.clone());
        push(&format!("ppt/slides/_rels/slide{}.xml.rels", i + 1), slide.rels.to_xml());
    }
    for (i, (name, xml)) in notes_files.iter().enumerate() {
        // notesSlide{i+1} belongs to slide i (notes files are only created for slides with notes, in order).
        let slide_number: usize = name
            .trim_start_matches("notesSlide")
            .trim_end_matches(".xml")
            .parse()
            .unwrap_or(i + 1);
        push(&format!("ppt/notesSlides/{name}"), xml.clone());
        let mut nrels = Rels::new();
        nrels.add("notesMaster", "../notesMasters/notesMaster1.xml");
        nrels.add("slide", &format!("../slides/slide{}.xml", slide_number));
        push(&format!("ppt/notesSlides/_rels/{name}.rels"), nrels.to_xml());
    }
    let media_files = std::mem::take(&mut builder.media_files);
    for media in &media_files {
        files.push((format!("ppt/media/{}", media.file_name), media.bytes.clone()));
    }
    let _ = slide_rids;

    // Write the ZIP archive atomically.
    let mut cursor = Cursor::new(Vec::new());
    {
        let mut zip = ZipWriter::new(&mut cursor);
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        for (name, bytes) in &files {
            zip.start_file(name.as_str(), options)?;
            zip.write_all(bytes)?;
        }
        zip.finish()?;
    }
    let bytes = cursor.into_inner();
    atomic_write(path, &bytes)?;
    let _ = now_ms();
    Ok(builder.warnings)
}

/// Embed a rasterized page background (used for annotated PDF pages) as a full-slide picture.
fn pdf_picture_xml(
    builder: &mut PptxBuilder,
    rels: &mut Rels,
    image: &ExportImage,
    page_w: f64,
    page_h: f64,
    _key: &str,
) -> Option<String> {
    let (mime, bytes) = read_data_url(&image.data_url).ok()?;
    let (ext, data) = match mime.as_str() {
        "image/png" => ("png", bytes),
        "image/jpeg" | "image/jpg" => ("jpeg", bytes),
        _ => match image::load_from_memory(&bytes) {
            Ok(img) => {
                let mut cursor = Cursor::new(Vec::new());
                img.write_to(&mut cursor, image::ImageFormat::Png).ok()?;
                ("png", cursor.into_inner())
            }
            Err(_) => return None,
        },
    };
    let file_name = format!("image{}.{ext}", builder.media_files.len() + 1);
    builder.media_files.push(MediaItem { file_name: file_name.clone(), bytes: data });
    let rid = rels.add("image", &format!("../media/{file_name}"));
    let id = builder.id();
    Some(format!(
        "<p:pic><p:nvPicPr><p:cNvPr id=\"{id}\" name=\"Page Background {id}\"/><p:cNvPicPr><a:picLocks noChangeAspect=\"1\"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed=\"{rid}\"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>{}<a:prstGeom prst=\"rect\"><a:avLst/></a:prstGeom></p:spPr></p:pic>",
        xfrm_xml(0.0, 0.0, page_w, page_h, 0.0)
    ))
}

