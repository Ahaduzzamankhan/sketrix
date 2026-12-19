//! SVG, HTML and Markdown exporters.

use crate::error::{CoreError, CoreResult};
use crate::export::*;
use crate::fsutil::{atomic_write, escape_xml};
use serde_json::Value;
use std::path::Path;

fn dash_array(dash: &str, width: f64) -> String {
    let w = width.max(0.5);
    match dash {
        "dashed" => format!("{:.2} {:.2}", w * 3.0 + 1.0, w * 2.0 + 1.0),
        "dotted" => format!("{:.2} {:.2}", w, w * 1.8 + 0.6),
        _ => String::new(),
    }
}

fn svg_text_attrs(size: f64, family: &str, bold: bool, italic: bool, underline: bool, color: &str) -> String {
    let mut out = format!(
        "font-size=\"{size:.2}\" font-family=\"{}\" fill=\"{}\"",
        escape_xml(family),
        escape_xml(color)
    );
    if bold {
        out.push_str(" font-weight=\"700\"");
    }
    if italic {
        out.push_str(" font-style=\"italic\"");
    }
    if underline {
        out.push_str(" text-decoration=\"underline\"");
    }
    out
}

fn emit_svg_lines(out: &mut String, lines: &[TextLine], box_w: f64, padding: f64, offset_y: f64, d: &TextDefaults) {
    let content_w = (box_w - padding * 2.0).max(0.0);
    for line in lines {
        let x0 = padding
            + match line.align.as_str() {
                "center" => ((content_w - line.width) / 2.0).max(0.0),
                "right" => (content_w - line.width).max(0.0),
                _ => 0.0,
            };
        let max_size = line.segs.iter().map(|s| s.size).fold(d.size, f64::max);
        let baseline = offset_y + line.y + line.height * 0.5 + max_size * 0.34;
        let mut x = x0;
        for seg in &line.segs {
            let attrs = svg_text_attrs(seg.size, &seg.family, seg.bold, seg.italic, seg.underline, &seg.color);
            let text = escape_xml(&seg.text);
            out.push_str(&format!("<text x=\"{x:.2}\" y=\"{baseline:.2}\" {attrs} xml:space=\"preserve\">{text}</text>"));
            x += seg.width;
        }
    }
}

fn svg_geometry_element(geom: &Geometry, w: f64, h: f64, attrs: &str) -> String {
    match geom {
        Geometry::Rect => format!("<rect x=\"0\" y=\"0\" width=\"{w:.2}\" height=\"{h:.2}\" {attrs}/>"),
        Geometry::RoundRect(r) => format!(
            "<rect x=\"0\" y=\"0\" width=\"{w:.2}\" height=\"{h:.2}\" rx=\"{r:.2}\" ry=\"{r:.2}\" {attrs}/>"
        ),
        Geometry::Ellipse => format!(
            "<ellipse cx=\"{:.2}\" cy=\"{:.2}\" rx=\"{:.2}\" ry=\"{:.2}\" {attrs}/>",
            w / 2.0,
            h / 2.0,
            w / 2.0,
            h / 2.0
        ),
        Geometry::Polygon(pts) => {
            let points: Vec<String> = pts.iter().map(|(x, y)| format!("{x:.2},{y:.2}")).collect();
            format!("<polygon points=\"{}\" {attrs}/>", points.join(" "))
        }
    }
}

fn stroke_attrs(color: Option<&str>, width: f64, opacity: f64, dash: &str, extra: &str) -> String {
    let Some(color) = color else {
        return format!("stroke=\"none\"{extra}");
    };
    let w = width.max(0.25);
    let da = dash_array(dash, w);
    let dash_attr = if da.is_empty() { String::new() } else { format!(" stroke-dasharray=\"{da}\"") };
    format!(
        "stroke=\"{}\" stroke-width=\"{w:.2}\" stroke-opacity=\"{opacity:.3}\" stroke-linecap=\"round\" stroke-linejoin=\"round\"{dash_attr}{extra}",
        escape_xml(color)
    )
}

struct SvgCtx<'a> {
    req: &'a ExportRequest,
    page: &'a ExportPage,
    out: String,
    defs: String,
    seq: usize,
}

impl<'a> SvgCtx<'a> {
    fn next_id(&mut self, prefix: &str) -> String {
        self.seq += 1;
        format!("{prefix}{}", self.seq)
    }

    fn object(&mut self, obj: &Value) {
        let kind = kind_of(obj);
        let (x, y, w, h) = bounds_of(obj);
        let rot = f(obj, "rotation", 0.0);
        let obj_alpha = f(obj, "opacity", 1.0).clamp(0.0, 1.0);
        let rot_attr = if rot.abs() > 0.01 {
            format!(" transform=\"rotate({rot:.2} {:.2} {:.2})\"", x + w / 2.0, y + h / 2.0)
        } else {
            String::new()
        };
        let mut body = String::new();
        match kind.as_str() {
            "shape" => {
                let st = style_of(obj).clone();
                let shape_kind = s(obj, "shape").unwrap_or_else(|| "rectangle".into());
                let geom = shape_geometry(&shape_kind, w, h, Some(obj));
                let fill = optional_color(&st, "fill");
                let fill_alpha = f(&st, "fillOpacity", 1.0).clamp(0.0, 1.0) * obj_alpha;
                let stroke = optional_color(&st, "stroke");
                let stroke_w = f(&st, "strokeWidth", 2.0);
                let stroke_alpha = f(&st, "opacity", 1.0).clamp(0.0, 1.0) * obj_alpha;
                let attrs = match &fill {
                    Some(hex) => format!("fill=\"{}\" fill-opacity=\"{fill_alpha:.3}\"", escape_xml(hex)),
                    None => "fill=\"none\"".to_string(),
                };
                let attrs = format!("{attrs} {}", stroke_attrs(stroke.as_deref(), stroke_w, stroke_alpha, &dash_of(&st), ""));
                body.push_str(&format!("<g transform=\"translate({x:.2} {y:.2})\">"));
                body.push_str(&svg_geometry_element(&geom, w, h, &attrs));
                if let Some(text) = s(obj, "text").filter(|t| !t.trim().is_empty()) {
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
                    emit_svg_lines(&mut body, &lines, w, 8.0, ((h - total) / 2.0).max(4.0), &d);
                }
                body.push_str("</g>");
            }
            "text" => {
                let st = style_of(obj);
                let d = TextDefaults::from_text_object(obj);
                let padding = f(st, "padding", 4.0);
                let (lines, _) = layout_text_object(obj);
                body.push_str(&format!("<g transform=\"translate({x:.2} {y:.2})\">"));
                if let Some(bg) = optional_color(st, "backgroundColor") {
                    body.push_str(&format!(
                        "<rect x=\"0\" y=\"0\" width=\"{w:.2}\" height=\"{h:.2}\" fill=\"{}\" fill-opacity=\"{obj_alpha:.3}\"/>",
                        escape_xml(&bg)
                    ));
                }
                emit_svg_lines(&mut body, &lines, w, padding, padding, &d);
                body.push_str("</g>");
            }
            "sticky" => {
                let st = style_of(obj);
                let fill = color_or(st, "fill", "#FEF3C7");
                let color = color_or(st, "textColor", "#1F2937");
                let size = f(st, "fontSize", 16.0);
                let family = s(st, "fontFamily").unwrap_or_else(|| "Inter".into());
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
                let (lines, _) = layout_paragraphs(&paragraphs, (w - 24.0).max(16.0), &d);
                body.push_str(&format!("<g transform=\"translate({x:.2} {y:.2})\">"));
                body.push_str(&format!(
                    "<rect x=\"0\" y=\"0\" width=\"{w:.2}\" height=\"{h:.2}\" rx=\"8\" fill=\"{}\" fill-opacity=\"{obj_alpha:.3}\"/>",
                    escape_xml(&fill)
                ));
                emit_svg_lines(&mut body, &lines, w, 12.0, 12.0, &d);
                body.push_str("</g>");
            }
            "stroke" => {
                let pts = points_of(obj);
                if pts.len() >= 2 {
                    let st = style_of(obj);
                    let color = color_or(st, "color", "#111827");
                    let width = f(st, "width", 2.0);
                    let opacity = f(st, "opacity", 1.0).clamp(0.0, 1.0) * obj_alpha;
                    let d: Vec<String> = pts
                        .iter()
                        .enumerate()
                        .map(|(i, (px, py))| format!("{}{:.2} {:.2}", if i == 0 { "M" } else { "L" }, px, py))
                        .collect();
                    body.push_str(&format!(
                        "<path d=\"{}\" fill=\"none\" {}/>",
                        d.join(" "),
                        stroke_attrs(Some(&color), width, opacity, &dash_of(st), "")
                    ));
                } else if pts.len() == 1 {
                    let st = style_of(obj);
                    let color = color_or(st, "color", "#111827");
                    let r = f(st, "width", 2.0) / 2.0;
                    body.push_str(&format!(
                        "<circle cx=\"{:.2}\" cy=\"{:.2}\" r=\"{r:.2}\" fill=\"{}\" fill-opacity=\"{:.3}\"/>",
                        pts[0].0,
                        pts[0].1,
                        escape_xml(&color),
                        f(st, "opacity", 1.0) * obj_alpha
                    ));
                }
            }
            "connector" => {
                let st = style_of(obj);
                let color = color_or(st, "color", "#111827");
                let width = f(st, "width", 2.0);
                let opacity = f(st, "opacity", 1.0).clamp(0.0, 1.0) * obj_alpha;
                let start = obj.get("start").cloned().unwrap_or(Value::Null);
                let end = obj.get("end").cloned().unwrap_or(Value::Null);
                let sx = f(&start, "x", 0.0);
                let sy = f(&start, "y", 0.0);
                let ex = f(&end, "x", 0.0);
                let ey = f(&end, "y", 0.0);
                let routing = s(obj, "routing").unwrap_or_else(|| "straight".into());
                let pts: Vec<(f64, f64)> = match routing.as_str() {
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
                };
                let d: Vec<String> = pts
                    .iter()
                    .enumerate()
                    .map(|(i, (px, py))| format!("{}{:.2} {:.2}", if i == 0 { "M" } else { "L" }, px, py))
                    .collect();
                body.push_str(&format!(
                    "<path d=\"{}\" fill=\"none\" {}/>",
                    d.join(" "),
                    stroke_attrs(Some(&color), width, opacity, &dash_of(st), "")
                ));
                let arrow_len = (width * 4.0).max(10.0);
                let mut arrow = |tip: (f64, f64), from: (f64, f64)| {
                    let dx = tip.0 - from.0;
                    let dy = tip.1 - from.1;
                    let len = (dx * dx + dy * dy).sqrt();
                    if len < 1e-6 {
                        return;
                    }
                    let (ux, uy) = (dx / len, dy / len);
                    let base = (tip.0 - ux * arrow_len, tip.1 - uy * arrow_len);
                    let half = arrow_len * 0.42;
                    body.push_str(&format!(
                        "<polygon points=\"{:.2},{:.2} {:.2},{:.2} {:.2},{:.2}\" fill=\"{}\" fill-opacity=\"{opacity:.3}\"/>",
                        tip.0,
                        tip.1,
                        base.0 - uy * half,
                        base.1 + ux * half,
                        base.0 + uy * half,
                        base.1 - ux * half,
                        escape_xml(&color)
                    ));
                };
                if b(obj, "arrowEnd", true) && pts.len() >= 2 {
                    arrow(*pts.last().unwrap(), pts[pts.len() - 2]);
                }
                if b(obj, "arrowStart", false) && pts.len() >= 2 {
                    arrow(pts[0], pts[1]);
                }
            }
            "image" => {
                let asset_id = s(obj, "assetId").unwrap_or_default();
                if let Some(asset) = self.req.assets.get(&asset_id) {
                    let mask = s(obj, "mask").unwrap_or_else(|| "none".into());
                    let (cx, cy, cw, ch) = match obj.get("crop").and_then(Value::as_object) {
                        Some(crop) => (
                            crop.get("x").and_then(Value::as_f64).unwrap_or(0.0).clamp(0.0, 0.99),
                            crop.get("y").and_then(Value::as_f64).unwrap_or(0.0).clamp(0.0, 0.99),
                            crop.get("width").and_then(Value::as_f64).unwrap_or(1.0).clamp(0.01, 1.0),
                            crop.get("height").and_then(Value::as_f64).unwrap_or(1.0).clamp(0.01, 1.0),
                        ),
                        None => (0.0, 0.0, 1.0, 1.0),
                    };
                    let clip_id = self.next_id("clip");
                    if mask == "circle" {
                        self.defs.push_str(&format!(
                            "<clipPath id=\"{clip_id}\"><ellipse cx=\"{:.2}\" cy=\"{:.2}\" rx=\"{:.2}\" ry=\"{:.2}\"/></clipPath>",
                            x + w / 2.0,
                            y + h / 2.0,
                            w / 2.0,
                            h / 2.0
                        ));
                    } else if mask == "rounded" {
                        self.defs.push_str(&format!(
                            "<clipPath id=\"{clip_id}\"><rect x=\"{x:.2}\" y=\"{y:.2}\" width=\"{w:.2}\" height=\"{h:.2}\" rx=\"12\"/></clipPath>"
                        ));
                    } else {
                        self.defs.push_str(&format!(
                            "<clipPath id=\"{clip_id}\"><rect x=\"{x:.2}\" y=\"{y:.2}\" width=\"{w:.2}\" height=\"{h:.2}\"/></clipPath>"
                        ));
                    }
                    let dw = w / cw;
                    let dh = h / ch;
                    let ix = x - cx * dw;
                    let iy = y - cy * dh;
                    body.push_str(&format!(
                        "<g clip-path=\"url(#{clip_id})\" opacity=\"{obj_alpha:.3}\"><image href=\"{}\" x=\"{ix:.2}\" y=\"{iy:.2}\" width=\"{dw:.2}\" height=\"{dh:.2}\" preserveAspectRatio=\"none\"/></g>",
                        escape_xml(&asset.data_url)
                    ));
                }
            }
            "table" => {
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
                if !rows.is_empty() && w > 0.0 && h > 0.0 {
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
                    body.push_str(&format!("<g transform=\"translate({x:.2} {y:.2})\">"));
                    for (r, row) in rows.iter().enumerate() {
                        for col in 0..cols {
                            let x0 = col as f64 * cell_w;
                            let top = r as f64 * cell_h;
                            body.push_str(&format!(
                                "<rect x=\"{x0:.2}\" y=\"{top:.2}\" width=\"{cell_w:.2}\" height=\"{cell_h:.2}\" fill=\"{}\" stroke=\"{}\" stroke-width=\"1\"/>",
                                if r == 0 { &header_fill } else { &cell_fill },
                                escape_xml(&border)
                            ));
                            let text = row.get(col).cloned().unwrap_or_default();
                            if !text.is_empty() {
                                let paragraphs = plain_paragraphs(&text, r == 0, &text_color, font_size, &family, "left");
                                let (lines, total) = layout_paragraphs(&paragraphs, (cell_w - 12.0).max(8.0), &d);
                                body.push_str(&format!("<g transform=\"translate({x0:.2} {:.2})\">", top + ((cell_h - total) / 2.0).max(2.0)));
                                emit_svg_lines(&mut body, &lines, cell_w, 6.0, 0.0, &d);
                                body.push_str("</g>");
                            }
                        }
                    }
                    body.push_str("</g>");
                }
            }
            _ => {}
        }
        if !body.is_empty() {
            self.out.push_str(&format!("<g opacity=\"{obj_alpha:.3}\"{rot_attr}>{body}</g>"));
        }
    }
}

fn page_svg_inner(req: &ExportRequest, page: &ExportPage, prefix: &str) -> (String, String) {
    let mut ctx = SvgCtx { req, page, out: String::new(), defs: String::new(), seq: 0 };
    if req.options.include_background {
        let bg = &page.background;
        let color = color_or(bg, "color", "#FFFFFF");
        if color != "transparent" {
            ctx.out.push_str(&format!(
                "<rect x=\"0\" y=\"0\" width=\"{:.2}\" height=\"{:.2}\" fill=\"{}\"/>",
                page.width,
                page.height,
                escape_xml(&color)
            ));
        }
        let pattern = s(bg, "pattern").unwrap_or_else(|| "none".into());
        if pattern != "none" {
            let grid = f(bg, "gridSize", 24.0).max(4.0);
            let grid_color = color_or(bg, "gridColor", "#D4D4D8");
            let pat_id = format!("{prefix}pat");
            let pat_body = match pattern.as_str() {
                "dots" => format!("<circle cx=\"{:.2}\" cy=\"{:.2}\" r=\"1.1\" fill=\"{}\"/>", grid / 2.0, grid / 2.0, escape_xml(&grid_color)),
                "lines" => format!(
                    "<path d=\"M 0 {g:.2} H {g:.2}\" stroke=\"{}\" stroke-width=\"0.6\"/>",
                    escape_xml(&grid_color),
                    g = grid
                ),
                _ => format!(
                    "<path d=\"M {g:.2} 0 V {g:.2} M 0 {g:.2} H {g:.2}\" stroke=\"{}\" stroke-width=\"0.6\"/>",
                    escape_xml(&grid_color),
                    g = grid
                ),
            };
            ctx.defs.push_str(&format!(
                "<pattern id=\"{pat_id}\" width=\"{grid}\" height=\"{grid}\" patternUnits=\"userSpaceOnUse\">{pat_body}</pattern>"
            ));
            ctx.out.push_str(&format!(
                "<rect x=\"0\" y=\"0\" width=\"{:.2}\" height=\"{:.2}\" fill=\"url(#{pat_id})\"/>",
                page.width, page.height
            ));
        }
    }
    ctx.out.push_str("<g id=\"layer-page\">");
    if let Some(_pdf_bg) = &page.pdf_background {
        // Rasterized source pages are not sent as assets; the frontend renders them into
        // the SVG path only for PDF annotation export through embedded images when present.
    }
    for obj in &page.objects {
        ctx.object(obj);
    }
    ctx.out.push_str("</g>");
    (std::mem::take(&mut ctx.defs), std::mem::take(&mut ctx.out))
}

fn build_svg(req: &ExportRequest) -> CoreResult<String> {
    if req.pages.is_empty() {
        return Err(CoreError::new("There are no pages to export"));
    }
    let gap = 24.0;
    let max_w = req.pages.iter().map(|p| p.width).fold(f64::MIN, f64::max);
    let total_h: f64 = req.pages.iter().map(|p| p.height).sum::<f64>() + gap * (req.pages.len().saturating_sub(1)) as f64;
    let mut defs_all = String::new();
    let mut body = String::new();
    let mut offset_y = 0.0;
    for (i, page) in req.pages.iter().enumerate() {
        let prefix = format!("p{i}-");
        let (defs, inner) = page_svg_inner(req, page, &prefix);
        defs_all.push_str(&defs);
        let offset_x = (max_w - page.width) / 2.0;
        body.push_str(&format!(
            "<g transform=\"translate({offset_x:.2} {offset_y:.2})\"><rect x=\"0\" y=\"0\" width=\"{:.2}\" height=\"{:.2}\" fill=\"#FFFFFF\" stroke=\"#D4D4D8\" stroke-width=\"1\"/>{inner}</g>",
            page.width, page.height
        ));
        offset_y += page.height + gap;
    }
    Ok(format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{max_w:.0}\" height=\"{total_h:.0}\" viewBox=\"0 0 {max_w:.0} {total_h:.0}\"><title>{}</title><defs>{defs_all}</defs>{body}</svg>\n",
        escape_xml(&req.title)
    ))
}

pub fn write_svg(req: &ExportRequest, path: &Path) -> CoreResult<Vec<String>> {
    let svg = build_svg(req)?;
    atomic_write(path, svg.as_bytes())?;
    Ok(vec![])
}

pub fn write_html(req: &ExportRequest, path: &Path) -> CoreResult<Vec<String>> {
    if req.pages.is_empty() {
        return Err(CoreError::new("There are no pages to export"));
    }
    let mut sections = String::new();
    let mut defs_all = String::new();
    for (i, page) in req.pages.iter().enumerate() {
        let prefix = format!("p{i}-");
        let (defs, inner) = page_svg_inner(req, page, &prefix);
        defs_all.push_str(&defs);
        let label = if page.title.is_empty() { format!("Page {}", i + 1) } else { page.title.clone() };
        let svg = format!(
            "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{:.0}\" height=\"{:.0}\" viewBox=\"0 0 {:.2} {:.2}\" role=\"img\" aria-label=\"{}\">{inner}</svg>",
            page.width,
            page.height,
            page.width,
            page.height,
            escape_xml(&label)
        );
        let section = format!(
            "<section class=\"page\">{}{}</section>",
            if page.title.is_empty() { String::new() } else { format!("<h2>{}</h2>", escape_xml(&page.title)) },
            svg
        );
        sections.push_str(&section);
    }
    let html = format!(
        "<!doctype html>\n<html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>{title}</title><style>body{{margin:0;background:#e4e4e7;font-family:Inter,system-ui,-apple-system,'Segoe UI',sans-serif;color:#18181b}}main{{padding:32px 16px;display:flex;flex-direction:column;align-items:center;gap:28px}}.page{{max-width:100%}}.page h2{{font-size:13px;font-weight:600;margin:0 0 8px;color:#52525b}}.page svg{{display:block;max-width:100%;height:auto;background:#fff;box-shadow:0 4px 18px rgb(0 0 0 / 0.12);border-radius:2px}}footer{{text-align:center;font-size:12px;color:#71717a;padding:0 0 28px}}</style></head><body><main><svg width=\"0\" height=\"0\" style=\"position:absolute\"><defs>{defs_all}</defs></svg>{sections}</main><footer>Created with Sketrix</footer></body></html>\n",
        title = escape_xml(&req.title)
    );
    atomic_write(path, html.as_bytes())?;
    Ok(vec![])
}

pub fn write_markdown(req: &ExportRequest, path: &Path) -> CoreResult<Vec<String>> {
    if req.pages.is_empty() {
        return Err(CoreError::new("There are no pages to export"));
    }
    let mut md = String::new();
    md.push_str(&format!("# {}\n\n", if req.title.trim().is_empty() { "Untitled" } else { req.title.trim() }));
    for (i, page) in req.pages.iter().enumerate() {
        let title = if page.title.trim().is_empty() { format!("Page {}", i + 1) } else { page.title.trim().to_string() };
        md.push_str(&format!("## {title}\n\n"));
        let mut wrote = false;
        for obj in &page.objects {
            match kind_of(obj).as_str() {
                "text" => {
                    if let Some(text) = object_plain_text(obj) {
                        if !text.trim().is_empty() {
                            md.push_str(text.trim_end());
                            md.push_str("\n\n");
                            wrote = true;
                        }
                    }
                }
                "sticky" | "shape" => {
                    if let Some(text) = object_plain_text(obj) {
                        md.push_str(text.trim());
                        md.push_str("\n\n");
                        wrote = true;
                    }
                }
                "table" => {
                    let rows: Vec<Vec<String>> = obj
                        .get("rows")
                        .and_then(Value::as_array)
                        .map(|r| {
                            r.iter()
                                .map(|row| {
                                    row.as_array()
                                        .map(|cells| cells.iter().map(|c| c.as_str().unwrap_or("").replace('\n', " ")).collect())
                                        .unwrap_or_default()
                                })
                                .collect()
                        })
                        .unwrap_or_default();
                    if !rows.is_empty() {
                        let cols = rows.iter().map(Vec::len).max().unwrap_or(1).max(1);
                        let header = rows[0].clone();
                        md.push_str(&format!(
                            "| {} |\n| {} |\n",
                            (0..cols).map(|c| header.get(c).cloned().unwrap_or_default()).collect::<Vec<_>>().join(" | "),
                            (0..cols).map(|_| "---").collect::<Vec<_>>().join(" | ")
                        ));
                        for row in rows.iter().skip(1) {
                            md.push_str(&format!(
                                "| {} |\n",
                                (0..cols).map(|c| row.get(c).cloned().unwrap_or_default()).collect::<Vec<_>>().join(" | ")
                            ));
                        }
                        md.push('\n');
                        wrote = true;
                    }
                }
                _ => {}
            }
        }
        if let Some(notes) = &page.notes {
            if req.options.include_notes && !notes.trim().is_empty() {
                md.push_str("> **Speaker notes:** ");
                md.push_str(&notes.trim().replace('\n', "\n> "));
                md.push_str("\n\n");
                wrote = true;
            }
        }
        if !wrote {
            md.push_str("_Empty page_\n\n");
        }
    }
    atomic_write(path, md.as_bytes())?;
    Ok(vec![])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fixtures::sample_request;

    #[test]
    fn svg_html_markdown_contain_content() {
        let req = sample_request("svg");
        let svg = build_svg(&req).unwrap();
        assert!(svg.contains("<svg"));
        assert!(svg.contains("Quarterly") && svg.contains("Review"));
        assert!(svg.contains("<image"));
        assert!(svg.contains("<polygon"));
        let html = {
            let mut r = sample_request("html");
            r.path = std::env::temp_dir().join(format!("sketrix-vec-{}.html", crate::fsutil::now_ms())).to_string_lossy().to_string();
            write_html(&r, Path::new(&r.path)).unwrap();
            let text = std::fs::read_to_string(&r.path).unwrap();
            let _ = std::fs::remove_file(&r.path);
            text
        };
        assert!(html.contains("<!doctype html>"));
        assert!(html.contains("Quarterly Review"));

        let mut r = sample_request("markdown");
        r.path = std::env::temp_dir().join(format!("sketrix-vec-{}.md", crate::fsutil::now_ms())).to_string_lossy().to_string();
        write_markdown(&r, Path::new(&r.path)).unwrap();
        let md = std::fs::read_to_string(&r.path).unwrap();
        let _ = std::fs::remove_file(&r.path);
        assert!(md.contains("# Sketrix Sample Deck"));
        assert!(md.contains("## Quarterly Review"));
        assert!(md.contains("Speaker notes"));
    }
}
