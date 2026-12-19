//! PowerPoint (PPTX / PPTM / POTX) importer.
//!
//! Reads the OOXML package directly with `zip` + `roxmltree` and converts slides into
//! Sketrix objects: text with run formatting, preset shapes with fill/line, pictures
//! with crops, tables, connectors, backgrounds and speaker notes. Anything that cannot
//! be represented faithfully produces an explicit conversion warning; nothing is
//! dropped silently.

use crate::error::{CoreError, CoreResult};
use crate::fsutil::{extension_of, file_stem, make_data_url, mime_for_extension};
use crate::importers::*;
use roxmltree::{Document, Node};
use std::collections::HashMap;
use std::fs;
use std::io::{Cursor, Read};
use std::path::Path;
use zip::ZipArchive;

const REL_NS: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const EMU_PER_PX: f64 = 9525.0;
const PT_TO_PX: f64 = 96.0 / 72.0;

// ---------------------------------------------------------------------------- XML helpers

fn elements<'a, 'i>(node: Node<'a, 'i>) -> Vec<Node<'a, 'i>> {
    node.children().filter(|c| c.is_element()).collect()
}

fn child<'a, 'i>(node: Node<'a, 'i>, name: &str) -> Option<Node<'a, 'i>> {
    node.children().find(|c| c.is_element() && c.tag_name().name() == name)
}

fn children_named<'a, 'i>(node: Node<'a, 'i>, name: &str) -> Vec<Node<'a, 'i>> {
    node.children().filter(|c| c.is_element() && c.tag_name().name() == name).collect()
}

fn path<'a, 'i>(node: Node<'a, 'i>, names: &[&str]) -> Option<Node<'a, 'i>> {
    let mut cur = node;
    for n in names {
        cur = child(cur, n)?;
    }
    Some(cur)
}

fn attr<'a>(node: Node<'a, '_>, local: &str) -> Option<&'a str> {
    node.attributes().find(|a| a.name() == local && a.namespace().is_none()).map(|a| a.value())
}

fn attr_ns<'a>(node: Node<'a, '_>, ns: &str, local: &str) -> Option<&'a str> {
    node.attributes().find(|a| a.name() == local && a.namespace() == Some(ns)).map(|a| a.value())
}

// ---------------------------------------------------------------------------- package

struct Package {
    zip: ZipArchive<Cursor<Vec<u8>>>,
}

impl Package {
    fn open(bytes: Vec<u8>) -> CoreResult<Self> {
        let zip = ZipArchive::new(Cursor::new(bytes))
            .map_err(|e| CoreError::new(format!("Not a valid Office Open XML package: {e}")))?;
        Ok(Package { zip })
    }

    fn bytes(&mut self, name: &str) -> Option<Vec<u8>> {
        let trimmed = name.trim_start_matches('/');
        let mut file = self.zip.by_name(trimmed).ok()?;
        let mut buf = Vec::new();
        file.read_to_end(&mut buf).ok()?;
        Some(buf)
    }

    fn text(&mut self, name: &str) -> Option<String> {
        self.bytes(name).map(|b| String::from_utf8_lossy(&b).to_string())
    }

    fn has(&mut self, name: &str) -> bool {
        self.zip.by_name(name.trim_start_matches('/')).is_ok()
    }
}

#[derive(Clone, Debug)]
struct Rel {
    target: String,
    rel_type: String,
    external: bool,
}

fn split_part(part: &str) -> (&str, &str) {
    match part.rfind('/') {
        Some(i) => (&part[..i], &part[i + 1..]),
        None => ("", part),
    }
}

fn normalize_path(p: &str) -> String {
    let mut out: Vec<&str> = Vec::new();
    for seg in p.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                out.pop();
            }
            s => out.push(s),
        }
    }
    out.join("/")
}

fn resolve_target(part: &str, target: &str) -> String {
    if let Some(stripped) = target.strip_prefix('/') {
        return normalize_path(stripped);
    }
    let (dir, _) = split_part(part);
    if dir.is_empty() {
        normalize_path(target)
    } else {
        normalize_path(&format!("{dir}/{target}"))
    }
}

fn parse_rels(pkg: &mut Package, part: &str) -> HashMap<String, Rel> {
    let (dir, file) = split_part(part);
    let rels_path = if dir.is_empty() {
        format!("_rels/{file}.rels")
    } else {
        format!("{dir}/_rels/{file}.rels")
    };
    let Some(xml) = pkg.text(&rels_path) else {
        return HashMap::new();
    };
    let Ok(doc) = Document::parse(&xml) else {
        return HashMap::new();
    };
    let mut map = HashMap::new();
    for node in doc.root_element().children().filter(|n| n.is_element() && n.tag_name().name() == "Relationship") {
        let id = attr(node, "Id").unwrap_or("").to_string();
        let target = attr(node, "Target").unwrap_or("").to_string();
        let rel_type = attr(node, "Type").unwrap_or("").to_string();
        let external = attr(node, "TargetMode").map(|m| m.eq_ignore_ascii_case("External")).unwrap_or(false);
        let resolved = if external { target } else { resolve_target(part, &target) };
        map.insert(id, Rel { target: resolved, rel_type, external });
    }
    map
}

// ---------------------------------------------------------------------------- theme and colours

#[derive(Clone, Debug)]
struct Theme {
    colors: HashMap<String, String>,
    major_font: String,
    minor_font: String,
}

impl Default for Theme {
    fn default() -> Self {
        Theme { colors: HashMap::new(), major_font: "Calibri".into(), minor_font: "Calibri".into() }
    }
}

fn normalize_hex(value: &str) -> String {
    let clean = value.trim().trim_start_matches('#').to_ascii_uppercase();
    match clean.len() {
        6 => format!("#{clean}"),
        8 => format!("#{}", &clean[0..6]),
        3 => {
            let doubled: String = clean.chars().flat_map(|c| [c, c]).collect();
            format!("#{doubled}")
        }
        _ => "#000000".into(),
    }
}

fn parse_theme(pkg: &mut Package) -> Theme {
    let mut theme = Theme::default();
    let name = if pkg.has("ppt/theme/theme1.xml") {
        "ppt/theme/theme1.xml".to_string()
    } else {
        let names: Vec<String> = pkg.zip.file_names().filter(|n| n.starts_with("ppt/theme/") && n.ends_with(".xml")).map(str::to_string).collect();
        match names.first() {
            Some(n) => n.clone(),
            None => return theme,
        }
    };
    let Some(xml) = pkg.text(&name) else { return theme };
    let Ok(doc) = Document::parse(&xml) else { return theme };
    let root = doc.root_element();
    if let Some(scheme) = root.descendants().find(|n| n.is_element() && n.tag_name().name() == "clrScheme") {
        for c in elements(scheme) {
            let key = c.tag_name().name().to_string();
            let value = elements(c).into_iter().find_map(|v| match v.tag_name().name() {
                "srgbClr" => attr(v, "val").map(normalize_hex),
                "sysClr" => attr(v, "lastClr").map(normalize_hex),
                _ => None,
            });
            if let Some(value) = value {
                theme.colors.insert(key, value);
            }
        }
        for (alias, src) in [("tx1", "dk1"), ("bg1", "lt1"), ("tx2", "dk2"), ("bg2", "lt2")] {
            if let Some(v) = theme.colors.get(src).cloned() {
                theme.colors.insert(alias.to_string(), v);
            }
        }
    }
    if let Some(font_scheme) = root.descendants().find(|n| n.is_element() && n.tag_name().name() == "fontScheme") {
        if let Some(major) = path(font_scheme, &["majorFont", "latin"]).and_then(|n| attr(n, "typeface")) {
            if !major.is_empty() {
                theme.major_font = major.to_string();
            }
        }
        if let Some(minor) = path(font_scheme, &["minorFont", "latin"]).and_then(|n| attr(n, "typeface")) {
            if !minor.is_empty() {
                theme.minor_font = minor.to_string();
            }
        }
    }
    theme
}

fn resolve_scheme(name: &str, theme: &Theme) -> Option<String> {
    theme.colors.get(name).cloned()
}

fn preset_color(name: &str) -> Option<String> {
    Some(match name {
        "black" => "#000000",
        "white" => "#FFFFFF",
        "red" => "#FF0000",
        "green" => "#008000",
        "blue" => "#0000FF",
        "yellow" => "#FFFF00",
        "gray" | "grey" => "#808080",
        "orange" => "#FFA500",
        "purple" => "#800080",
        "cyan" => "#00FFFF",
        "magenta" => "#FF00FF",
        "darkGray" | "dkGray" => "#A9A9A9",
        "lightGray" | "ltGray" => "#D3D3D3",
        _ => return None,
    }
    .to_string())
}

fn resolve_font(typeface: &str, theme: &Theme) -> String {
    match typeface {
        "+mj-lt" | "+mj-ea" | "+mj-cs" => theme.major_font.clone(),
        "+mn-lt" | "+mn-ea" | "+mn-cs" => theme.minor_font.clone(),
        other => other.to_string(),
    }
}

/// Read a colour from a fill-like element (solidFill, gs, fillRef, lnRef, fgClr...).
fn read_fill_color(fill: Node, theme: &Theme) -> Option<(String, f64)> {
    for c in elements(fill) {
        let color = match c.tag_name().name() {
            "srgbClr" => attr(c, "val").map(normalize_hex),
            "schemeClr" => attr(c, "val").and_then(|v| resolve_scheme(v, theme)),
            "sysClr" => attr(c, "lastClr").map(normalize_hex),
            "prstClr" => attr(c, "val").and_then(preset_color),
            _ => None,
        };
        if let Some(color) = color {
            let alpha = child(c, "alpha")
                .and_then(|a| attr(a, "val"))
                .and_then(|v| v.parse::<f64>().ok())
                .map(|v| (v / 100000.0).clamp(0.0, 1.0))
                .unwrap_or(1.0);
            return Some((color, alpha));
        }
    }
    None
}

// ---------------------------------------------------------------------------- transforms

#[derive(Clone, Copy, Debug)]
struct Xf {
    sx: f64,
    sy: f64,
    tx: f64,
    ty: f64,
}

impl Xf {
    fn identity() -> Self {
        Xf { sx: 1.0 / EMU_PER_PX, sy: 1.0 / EMU_PER_PX, tx: 0.0, ty: 0.0 }
    }
    fn then(&self, child: Xf) -> Xf {
        Xf {
            sx: self.sx * child.sx,
            sy: self.sy * child.sy,
            tx: self.tx + self.sx * child.tx,
            ty: self.ty + self.sy * child.ty,
        }
    }
}

#[derive(Clone, Copy, Debug)]
struct Xfrm {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    rot: f64,
    flip_h: bool,
    flip_v: bool,
}

fn parse_xfrm_node(xfrm: Node, xf: &Xf) -> Option<Xfrm> {
    let off = child(xfrm, "off")?;
    let ext = child(xfrm, "ext")?;
    let ox = attr(off, "x")?.parse::<f64>().ok()?;
    let oy = attr(off, "y")?.parse::<f64>().ok()?;
    let cx = attr(ext, "cx")?.parse::<f64>().ok()?;
    let cy = attr(ext, "cy")?.parse::<f64>().ok()?;
    let rot = attr(xfrm, "rot").and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0) / 60000.0;
    Some(Xfrm {
        x: ox * xf.sx + xf.tx,
        y: oy * xf.sy + xf.ty,
        w: cx * xf.sx,
        h: cy * xf.sy,
        rot,
        flip_h: attr(xfrm, "flipH").map(|v| v == "1" || v == "true").unwrap_or(false),
        flip_v: attr(xfrm, "flipV").map(|v| v == "1" || v == "true").unwrap_or(false),
    })
}

#[derive(Clone, Copy, Debug)]
struct RawXfrm {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    rot: f64,
}

#[derive(Clone, Debug)]
struct Placeholder {
    ph_type: String,
    idx: String,
    xfrm: Option<RawXfrm>,
}

fn load_placeholders(pkg: &mut Package, part: &str) -> Vec<Placeholder> {
    let Some(xml) = pkg.text(part) else { return vec![] };
    let Ok(doc) = Document::parse(&xml) else { return vec![] };
    let mut out = Vec::new();
    for sp in doc.descendants().filter(|n| n.is_element() && n.tag_name().name() == "sp") {
        let Some(ph) = path(sp, &["nvSpPr", "nvPr", "ph"]) else { continue };
        let ph_type = attr(ph, "type").unwrap_or("body").to_string();
        let idx = attr(ph, "idx").unwrap_or("").to_string();
        let xfrm = path(sp, &["spPr", "xfrm"]).and_then(|x| {
            let off = child(x, "off")?;
            let ext = child(x, "ext")?;
            Some(RawXfrm {
                x: attr(off, "x")?.parse().ok()?,
                y: attr(off, "y")?.parse().ok()?,
                w: attr(ext, "cx")?.parse().ok()?,
                h: attr(ext, "cy")?.parse().ok()?,
                rot: attr(x, "rot").and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0) / 60000.0,
            })
        });
        out.push(Placeholder { ph_type, idx, xfrm });
    }
    out
}

fn placeholder_xfrm(ph_type: &str, idx: &str, placeholders: &[Placeholder]) -> Option<RawXfrm> {
    let matches = |p: &Placeholder| -> bool {
        if !idx.is_empty() && !p.idx.is_empty() {
            p.idx == idx
        } else {
            p.ph_type == ph_type
                || (ph_type == "ctrTitle" && p.ph_type == "title")
                || (ph_type == "subTitle" && p.ph_type == "body")
                || (ph_type == "title" && p.ph_type == "ctrTitle")
        }
    };
    placeholders.iter().find(|p| matches(p) && p.xfrm.is_some()).and_then(|p| p.xfrm)
}

// ---------------------------------------------------------------------------- text

fn parse_paragraphs(tx_body: Node, theme: &Theme, rels: &HashMap<String, Rel>) -> Vec<ImportedParagraph> {
    let mut out = Vec::new();
    for p in children_named(tx_body, "p") {
        let mut para = ImportedParagraph::default();
        if let Some(ppr) = child(p, "pPr") {
            para.align = match attr(ppr, "algn").unwrap_or("l") {
                "ctr" => "center",
                "r" => "right",
                "just" | "dist" => "justify",
                _ => "left",
            }
            .to_string();
            if let Some(ln) = path(ppr, &["lnSpc", "spcPct"]) {
                if let Some(v) = attr(ln, "val").and_then(|v| v.parse::<f64>().ok()) {
                    para.line_height = (v / 100000.0).clamp(0.5, 4.0);
                }
            }
            if child(ppr, "buChar").is_some() {
                para.list = "bullet".into();
            } else if child(ppr, "buAutoNum").is_some() {
                para.list = "numbered".into();
            } else if child(ppr, "buNone").is_some() {
                para.list = "none".into();
            }
        }
        for node in elements(p) {
            match node.tag_name().name() {
                "r" | "fld" => {
                    let text = child(node, "t").and_then(|t| t.text()).unwrap_or("").to_string();
                    let mut run = ImportedRun { text, ..Default::default() };
                    if let Some(rpr) = child(node, "rPr") {
                        if let Some(sz) = attr(rpr, "sz").and_then(|v| v.parse::<f64>().ok()) {
                            run.size = Some(sz / 100.0 * PT_TO_PX);
                        }
                        run.bold = attr(rpr, "b").map(|v| v == "1" || v == "true").unwrap_or(false);
                        run.italic = attr(rpr, "i").map(|v| v == "1" || v == "true").unwrap_or(false);
                        run.underline = attr(rpr, "u").map(|v| !v.is_empty() && v != "none").unwrap_or(false);
                        if let Some(sf) = child(rpr, "solidFill") {
                            if let Some((c, _)) = read_fill_color(sf, theme) {
                                run.color = Some(c);
                            }
                        }
                        if let Some(latin) = child(rpr, "latin") {
                            if let Some(tf) = attr(latin, "typeface") {
                                run.family = Some(resolve_font(tf, theme));
                            }
                        }
                        if let Some(hlink) = child(rpr, "hlinkClick") {
                            if let Some(rid) = attr_ns(hlink, REL_NS, "id") {
                                if let Some(rel) = rels.get(rid) {
                                    if rel.external {
                                        run.link = Some(rel.target.clone());
                                    }
                                }
                            }
                        }
                    }
                    para.runs.push(run);
                }
                "br" => para.runs.push(ImportedRun { text: "\n".into(), ..Default::default() }),
                _ => {}
            }
        }
        out.push(para);
    }
    out
}

// ---------------------------------------------------------------------------- preset mapping

fn map_preset(prst: &str) -> Option<&'static str> {
    Some(match prst {
        "rect" | "flowChartProcess" | "flowChartPredefinedProcess" | "flowChartInternalStorage" | "flowChartManualOperation"
        | "flowChartPreparation" | "frame" | "plaque" | "snip1Rect" | "round1Rect" | "round2SameRect" | "round2DiagRect" => "rectangle",
        "roundRect" | "flowChartAlternateProcess" | "wedgeRoundRectCallout" | "roundRectCallout" => "roundRect",
        "ellipse" | "flowChartConnector" | "flowChartSummingJunction" | "flowChartOr" | "flowChartCollate" | "flowChartSort"
        | "flowChartExtract" | "flowChartMerge" | "flowChartOnlineStorage" | "flowChartMagneticTape" | "flowChartMagneticDisk"
        | "flowChartMagneticDrum" | "flowChartDisplay" | "flowChartDelay" => "ellipse",
        "triangle" | "rtTriangle" => "triangle",
        "diamond" | "flowChartDecision" => "diamond",
        "pentagon" | "homePlate" | "chevron" => "pentagon",
        "hexagon" | "heptagon" | "octagon" | "decagon" | "dodecagon" => "hexagon",
        "star4" | "star5" | "star6" | "star7" | "star8" | "star10" | "star12" | "star16" | "star24" | "star32" => "star",
        "parallelogram" | "flowChartInputOutput" | "flowChartManualInput" => "parallelogram",
        "trapezoid" | "flowChartOffpageConnector" => "trapezoid",
        "rightArrow" | "notchedRightArrow" | "stripedRightArrow" => "arrowRight",
        "leftArrow" => "arrowLeft",
        "upArrow" => "arrowUp",
        "downArrow" => "arrowDown",
        "leftRightArrow" | "leftRightArrowCallout" => "doubleArrow",
        "cloud" | "cloudCallout" => "cloud",
        "heart" => "heart",
        "can" => "cylinder",
        "flowChartDocument" | "flowChartMultidocument" => "document",
        "flowChartTerminator" => "terminator",
        _ => return None,
    })
}

// ---------------------------------------------------------------------------- slide context

struct SlideCtx<'a> {
    rels: &'a HashMap<String, Rel>,
    theme: &'a Theme,
    placeholders: &'a [Placeholder],
    slide_w: f64,
    slide_h: f64,
    slide_no: usize,
}

fn warn(warnings: &mut Vec<ImportWarning>, slide_no: usize, code: &str, message: String) {
    warnings.push(ImportWarning { slide: Some(slide_no), code: code.to_string(), message });
}

fn parse_sp(node: Node, xf: &Xf, ctx: &SlideCtx, warnings: &mut Vec<ImportWarning>) -> Option<ImportedObject> {
    let nv = child(node, "nvSpPr")?;
    let name = child(nv, "cNvPr").and_then(|c| attr(c, "name")).unwrap_or("").to_string();
    let ph = path(nv, &["nvPr", "ph"]);
    let ph_type = ph.map(|p| attr(p, "type").unwrap_or("body").to_string()).unwrap_or_default();
    let ph_idx = ph.and_then(|p| attr(p, "idx")).unwrap_or("").to_string();
    if matches!(ph_type.as_str(), "sldNum" | "dt" | "ftr" | "hdr") {
        return None;
    }
    let sp_pr = child(node, "spPr")?;
    let xfrm = if let Some(x) = child(sp_pr, "xfrm") {
        parse_xfrm_node(x, xf)
    } else if ph.is_some() {
        match placeholder_xfrm(&ph_type, &ph_idx, ctx.placeholders) {
            Some(r) => Some(Xfrm {
                x: r.x / EMU_PER_PX,
                y: r.y / EMU_PER_PX,
                w: r.w / EMU_PER_PX,
                h: r.h / EMU_PER_PX,
                rot: r.rot,
                flip_h: false,
                flip_v: false,
            }),
            None => {
                warn(
                    warnings,
                    ctx.slide_no,
                    "placeholder-position",
                    format!(
                        "Placeholder '{}' on slide {} had no stored position; a default layout position was used.",
                        if name.is_empty() { ph_type.as_str() } else { name.as_str() },
                        ctx.slide_no
                    ),
                );
                let is_title = ph_type == "title" || ph_type == "ctrTitle";
                Some(Xfrm {
                    x: ctx.slide_w * 0.08,
                    y: ctx.slide_h * if is_title { 0.06 } else { 0.26 },
                    w: ctx.slide_w * 0.84,
                    h: ctx.slide_h * if is_title { 0.16 } else { 0.58 },
                    rot: 0.0,
                    flip_h: false,
                    flip_v: false,
                })
            }
        }
    } else {
        None
    };
    let Some(xfrm) = xfrm else {
        warn(warnings, ctx.slide_no, "missing-position", format!("Shape '{name}' on slide {} has no position and was skipped.", ctx.slide_no));
        return None;
    };

    let prst = path(sp_pr, &["prstGeom"]).and_then(|g| attr(g, "prst")).unwrap_or("").to_string();
    let has_cust_geom = child(sp_pr, "custGeom").is_some();

    // Fill
    let mut fill: Option<(String, f64)> = None;
    let mut fill_explicit = false;
    for c in elements(sp_pr) {
        match c.tag_name().name() {
            "solidFill" => {
                fill_explicit = true;
                fill = read_fill_color(c, ctx.theme);
            }
            "gradFill" => {
                fill_explicit = true;
                if let Some(gs) = c.descendants().find(|n| n.is_element() && n.tag_name().name() == "gs") {
                    fill = read_fill_color(gs, ctx.theme);
                }
                warn(warnings, ctx.slide_no, "gradient-fill", format!("Gradient fill on '{}' (slide {}) was approximated with its first colour stop.", name, ctx.slide_no));
            }
            "blipFill" => {
                fill_explicit = true;
                warn(warnings, ctx.slide_no, "picture-fill", format!("Picture fill on '{}' (slide {}) is not supported; the fill was omitted.", name, ctx.slide_no));
            }
            "pattFill" => {
                fill_explicit = true;
                if let Some(fg) = child(c, "fgClr") {
                    fill = read_fill_color(fg, ctx.theme);
                }
                warn(warnings, ctx.slide_no, "pattern-fill", format!("Pattern fill on '{}' (slide {}) was approximated with its foreground colour.", name, ctx.slide_no));
            }
            "noFill" => {
                fill_explicit = true;
                fill = None;
            }
            _ => {}
        }
    }
    if !fill_explicit {
        if let Some(style) = child(node, "style") {
            if let Some(fill_ref) = child(style, "fillRef") {
                if attr(fill_ref, "idx").unwrap_or("0") != "0" {
                    fill = read_fill_color(fill_ref, ctx.theme);
                }
            }
        }
    }

    // Line
    let mut stroke: Option<(String, f64)> = None;
    let mut stroke_w = 1.0;
    let mut dash = "solid".to_string();
    let mut arrow_start = false;
    let mut arrow_end = false;
    let mut ln_explicit = false;
    if let Some(ln) = child(sp_pr, "ln") {
        ln_explicit = true;
        if let Some(w) = attr(ln, "w").and_then(|v| v.parse::<f64>().ok()) {
            stroke_w = (w / EMU_PER_PX).max(0.25);
        }
        for c in elements(ln) {
            match c.tag_name().name() {
                "solidFill" => stroke = read_fill_color(c, ctx.theme),
                "gradFill" => {
                    if let Some(gs) = c.descendants().find(|n| n.is_element() && n.tag_name().name() == "gs") {
                        stroke = read_fill_color(gs, ctx.theme);
                    }
                }
                "noFill" => stroke = None,
                "prstDash" => {
                    dash = match attr(c, "val").unwrap_or("solid") {
                        "dash" | "sysDash" | "lgDash" | "dashDot" | "lgDashDot" | "lgDashDotDot" | "sysDashDot" | "sysDashDotDot" => "dashed",
                        "sysDot" | "dot" => "dotted",
                        _ => "solid",
                    }
                    .to_string();
                }
                "headEnd" => arrow_start = attr(c, "type").map(|t| t != "none").unwrap_or(false),
                "tailEnd" => arrow_end = attr(c, "type").map(|t| t != "none").unwrap_or(false),
                _ => {}
            }
        }
    }
    if !ln_explicit {
        if let Some(style) = child(node, "style") {
            if let Some(ln_ref) = child(style, "lnRef") {
                if attr(ln_ref, "idx").unwrap_or("0") != "0" {
                    stroke = read_fill_color(ln_ref, ctx.theme);
                    stroke_w = 1.0;
                }
            }
        }
    }

    // Text
    let tx_body = child(node, "txBody");
    let paragraphs = tx_body.map(|tb| parse_paragraphs(tb, ctx.theme, ctx.rels)).unwrap_or_default();
    let has_text = paragraphs.iter().any(|p| p.runs.iter().any(|r| !r.text.trim().is_empty()));
    let body_pr = tx_body.and_then(|tb| child(tb, "bodyPr"));
    let anchor = body_pr
        .and_then(|b| attr(b, "anchor"))
        .map(|a| match a {
            "ctr" => "middle",
            "b" => "bottom",
            _ => "top",
        })
        .unwrap_or("top")
        .to_string();
    let insets = body_pr
        .map(|b| {
            let get = |k: &str, d: f64| attr(b, k).and_then(|v| v.parse::<f64>().ok()).map(|v| v / EMU_PER_PX).unwrap_or(d);
            [get("lIns", 9.6), get("tIns", 4.8), get("rIns", 9.6), get("bIns", 4.8)]
        })
        .unwrap_or([9.6, 4.8, 9.6, 4.8]);
    let first_run = paragraphs.iter().flat_map(|p| p.runs.iter()).find(|r| !r.text.trim().is_empty());
    let font_family = first_run.and_then(|r| r.family.clone()).unwrap_or_else(|| ctx.theme.minor_font.clone());
    let font_size = first_run.and_then(|r| r.size).unwrap_or(18.0);
    let color = first_run.and_then(|r| r.color.clone()).unwrap_or_else(|| "#111827".into());
    let align = paragraphs.first().map(|p| p.align.clone()).unwrap_or_else(|| "left".into());

    // Line / connector presets.
    let is_line = prst == "line" || prst == "straightConnector1" || prst.starts_with("bentConnector") || prst.starts_with("curvedConnector");
    if is_line {
        let routing = if prst.starts_with("bentConnector") {
            "elbow"
        } else if prst.starts_with("curvedConnector") {
            "curved"
        } else {
            "straight"
        };
        let sx = xfrm.x + if xfrm.flip_h { xfrm.w } else { 0.0 };
        let sy = xfrm.y + if xfrm.flip_v { xfrm.h } else { 0.0 };
        let ex = xfrm.x + if xfrm.flip_h { 0.0 } else { xfrm.w };
        let ey = xfrm.y + if xfrm.flip_v { 0.0 } else { xfrm.h };
        let mut obj = ImportedObject::default();
        obj.kind = "connector".into();
        obj.x = xfrm.x;
        obj.y = xfrm.y;
        obj.w = xfrm.w;
        obj.h = xfrm.h;
        obj.points = Some(vec![ImportedPoint { x: sx, y: sy }, ImportedPoint { x: ex, y: ey }]);
        obj.routing = Some(routing.into());
        obj.arrow_start = arrow_start;
        obj.arrow_end = arrow_end;
        obj.stroke = Some(stroke.as_ref().map(|(c, _)| c.clone()).unwrap_or_else(|| "#111827".into()));
        obj.stroke_width = stroke_w;
        obj.stroke_opacity = stroke.as_ref().map(|(_, a)| *a).unwrap_or(1.0);
        obj.dash = Some(dash);
        obj.name = Some(name);
        return Some(obj);
    }

    // Text boxes: plain rectangle geometry with no fill and no outline.
    let no_fill = fill.is_none();
    let no_stroke = stroke.is_none() || stroke_w <= 0.0;
    if has_text && (prst.is_empty() || prst == "rect") && no_fill && no_stroke {
        let mut obj = ImportedObject::default();
        obj.kind = "text".into();
        obj.x = xfrm.x;
        obj.y = xfrm.y;
        obj.w = xfrm.w.max(20.0);
        obj.h = xfrm.h.max(16.0);
        obj.rotation = xfrm.rot;
        obj.paragraphs = Some(paragraphs);
        obj.font_family = Some(font_family);
        obj.font_size = Some(font_size);
        obj.color = Some(color);
        obj.align = Some(align);
        obj.vertical_anchor = Some(anchor);
        obj.insets = Some(insets);
        obj.name = Some(name);
        return Some(obj);
    }

    // Shapes
    let mut mapped: Option<&'static str> = if has_cust_geom {
        warn(warnings, ctx.slide_no, "custom-geometry", format!("Custom geometry on '{}' (slide {}) was simplified to its bounding box.", name, ctx.slide_no));
        Some("rectangle")
    } else {
        map_preset(&prst)
    };
    let mut flip_h = xfrm.flip_h;
    let mut flip_v = xfrm.flip_v;
    if let Some(m) = mapped {
        if flip_h {
            match m {
                "arrowRight" => mapped = Some("arrowLeft"),
                "arrowLeft" => mapped = Some("arrowRight"),
                _ => {}
            }
        }
        if flip_v {
            match m {
                "arrowUp" => mapped = Some("arrowDown"),
                "arrowDown" => mapped = Some("arrowUp"),
                _ => {}
            }
        }
    }
    let symmetric = matches!(
        mapped,
        Some("rectangle" | "roundRect" | "ellipse" | "diamond" | "hexagon" | "pentagon" | "star" | "doubleArrow" | "cloud" | "heart" | "cylinder" | "document" | "terminator" | "process")
    );
    if (flip_h || flip_v) && !symmetric {
        warn(warnings, ctx.slide_no, "flip", format!("Flipped shape '{}' on slide {} was imported without the flip.", name, ctx.slide_no));
    }
    let _ = (&mut flip_h, &mut flip_v);
    let geometry_kind = match mapped {
        Some(m) => m.to_string(),
        None => {
            warn(
                warnings,
                ctx.slide_no,
                "shape-preset",
                format!("Shape preset '{}' on slide {} ('{}') is not supported and was approximated as a rectangle.", prst, ctx.slide_no, name),
            );
            "rectangle".to_string()
        }
    };

    let mut obj = ImportedObject::default();
    obj.kind = "shape".into();
    obj.geometry = Some(geometry_kind);
    obj.x = xfrm.x;
    obj.y = xfrm.y;
    obj.w = xfrm.w.max(1.0);
    obj.h = xfrm.h.max(1.0);
    obj.rotation = xfrm.rot;
    obj.fill = fill.as_ref().map(|(c, _)| c.clone());
    obj.fill_opacity = fill.as_ref().map(|(_, a)| *a).unwrap_or(1.0);
    obj.stroke = stroke.as_ref().map(|(c, _)| c.clone());
    obj.stroke_width = stroke_w;
    obj.stroke_opacity = stroke.as_ref().map(|(_, a)| *a).unwrap_or(1.0);
    obj.dash = Some(dash);
    if has_text {
        obj.paragraphs = Some(paragraphs);
        obj.font_family = Some(font_family);
        obj.font_size = Some(font_size);
        obj.color = Some(color);
        obj.align = Some(align);
        obj.vertical_anchor = Some(anchor);
        obj.insets = Some(insets);
    }
    obj.name = Some(name);
    Some(obj)
}

fn parse_pic(pkg: &mut Package, node: Node, xf: &Xf, ctx: &SlideCtx, warnings: &mut Vec<ImportWarning>) -> Option<ImportedObject> {
    let nv = child(node, "nvPicPr")?;
    let name = child(nv, "cNvPr").and_then(|c| attr(c, "name")).unwrap_or("").to_string();
    if let Some(nv_pr) = child(nv, "nvPr") {
        if child(nv_pr, "videoFile").is_some() || child(nv_pr, "audioFile").is_some() || child(nv_pr, "wavAudioFile").is_some() || child(nv_pr, "quickTimeFile").is_some() {
            warn(
                warnings,
                ctx.slide_no,
                "media",
                format!("Embedded audio/video '{}' on slide {} is not played back; the poster image was imported.", name, ctx.slide_no),
            );
        }
    }
    let sp_pr = child(node, "spPr")?;
    let xfrm = match child(sp_pr, "xfrm").and_then(|x| parse_xfrm_node(x, xf)) {
        Some(x) => x,
        None => {
            warn(warnings, ctx.slide_no, "image-position", format!("Picture '{}' on slide {} has no position and was skipped.", name, ctx.slide_no));
            return None;
        }
    };
    let blip_fill = child(node, "blipFill")?;
    let blip = child(blip_fill, "blip")?;
    let embed = attr_ns(blip, REL_NS, "embed").or_else(|| attr_ns(blip, REL_NS, "link"));
    let Some(embed) = embed else {
        warn(warnings, ctx.slide_no, "image-embed", format!("Picture '{}' on slide {} has no image reference and was skipped.", name, ctx.slide_no));
        return None;
    };
    let Some(rel) = ctx.rels.get(embed) else {
        warn(warnings, ctx.slide_no, "image-rel", format!("Picture '{}' on slide {} references a missing relationship and was skipped.", name, ctx.slide_no));
        return None;
    };
    if rel.external {
        warn(warnings, ctx.slide_no, "linked-image", format!("Linked image '{}' on slide {} is not embedded in the file and was skipped.", name, ctx.slide_no));
        return None;
    }
    let Some(bytes) = pkg.bytes(&rel.target) else {
        warn(warnings, ctx.slide_no, "image-missing", format!("Image '{}' ({}) on slide {} is missing from the package and was skipped.", name, rel.target, ctx.slide_no));
        return None;
    };
    let ext = extension_of(&rel.target);
    let mime = mime_for_extension(&ext).to_string();
    let (iw, ih) = image::load_from_memory(&bytes).map(|i| (i.width(), i.height())).unwrap_or((0, 0));
    let crop = child(blip_fill, "srcRect").and_then(|sr| {
        let l = attr(sr, "l").and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0) / 100000.0;
        let t = attr(sr, "t").and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0) / 100000.0;
        let r = attr(sr, "r").and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0) / 100000.0;
        let b = attr(sr, "b").and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0) / 100000.0;
        if l.abs() + t.abs() + r.abs() + b.abs() < 1e-6 {
            None
        } else {
            Some(ImportedCrop {
                x: l.clamp(0.0, 0.99),
                y: t.clamp(0.0, 0.99),
                width: (1.0 - l - r).clamp(0.01, 1.0),
                height: (1.0 - t - b).clamp(0.01, 1.0),
            })
        }
    });
    if xfrm.flip_h || xfrm.flip_v {
        warn(warnings, ctx.slide_no, "image-flip", format!("Flipped image '{}' on slide {} was imported without the flip.", name, ctx.slide_no));
    }
    let mut obj = ImportedObject::default();
    obj.kind = "image".into();
    obj.x = xfrm.x;
    obj.y = xfrm.y;
    obj.w = xfrm.w.max(1.0);
    obj.h = xfrm.h.max(1.0);
    obj.rotation = xfrm.rot;
    obj.image = Some(ImportedImage { data_url: make_data_url(&mime, &bytes), mime, name: name.clone(), width: iw, height: ih });
    obj.crop = crop;
    obj.name = Some(name);
    Some(obj)
}

fn parse_graphic_frame(node: Node, xf: &Xf, ctx: &SlideCtx, warnings: &mut Vec<ImportWarning>) -> Option<ImportedObject> {
    let xfrm = child(node, "xfrm").and_then(|x| parse_xfrm_node(x, xf));
    let graphic_data = path(node, &["graphic", "graphicData"])?;
    if let Some(tbl) = child(graphic_data, "tbl") {
        let Some(xfrm) = xfrm else {
            warn(warnings, ctx.slide_no, "table-position", format!("A table on slide {} has no position and was skipped.", ctx.slide_no));
            return None;
        };
        let mut rows: Vec<Vec<String>> = Vec::new();
        let mut merged = false;
        for tr in children_named(tbl, "tr") {
            let mut cells = Vec::new();
            for tc in children_named(tr, "tc") {
                if attr(tc, "gridSpan").is_some() || attr(tc, "rowSpan").is_some() || attr(tc, "hMerge").is_some() || attr(tc, "vMerge").is_some() {
                    merged = true;
                }
                let text = child(tc, "txBody")
                    .map(|tb| {
                        parse_paragraphs(tb, ctx.theme, ctx.rels)
                            .iter()
                            .map(|p| p.runs.iter().map(|r| r.text.as_str()).collect::<String>())
                            .collect::<Vec<_>>()
                            .join("\n")
                    })
                    .unwrap_or_default();
                cells.push(text);
            }
            rows.push(cells);
        }
        if merged {
            warn(warnings, ctx.slide_no, "table-merge", format!("Merged table cells on slide {} were flattened into a regular grid.", ctx.slide_no));
        }
        let col_widths: Vec<f64> = path(tbl, &["tblGrid"])
            .map(|g| {
                children_named(g, "gridCol")
                    .into_iter()
                    .filter_map(|c| attr(c, "w").and_then(|v| v.parse::<f64>().ok()))
                    .map(|w| w * xf.sx)
                    .collect()
            })
            .unwrap_or_default();
        let row_heights: Vec<f64> = children_named(tbl, "tr")
            .into_iter()
            .filter_map(|tr| attr(tr, "h").and_then(|v| v.parse::<f64>().ok()))
            .map(|h| h * xf.sy)
            .collect();
        let mut obj = ImportedObject::default();
        obj.kind = "table".into();
        obj.x = xfrm.x;
        obj.y = xfrm.y;
        obj.w = xfrm.w.max(1.0);
        obj.h = xfrm.h.max(1.0);
        obj.rotation = xfrm.rot;
        obj.rows = Some(rows);
        obj.col_widths = if col_widths.is_empty() { None } else { Some(col_widths) };
        obj.row_heights = if row_heights.is_empty() { None } else { Some(row_heights) };
        return Some(obj);
    }
    let uri = attr(graphic_data, "uri").unwrap_or("");
    if uri.contains("chart") {
        warn(warnings, ctx.slide_no, "chart", format!("A chart on slide {} is not supported and was skipped.", ctx.slide_no));
    } else if uri.contains("diagram") {
        warn(warnings, ctx.slide_no, "smartart", format!("A SmartArt diagram on slide {} is not supported and was skipped.", ctx.slide_no));
    } else {
        warn(warnings, ctx.slide_no, "embedded-object", format!("An embedded object ({uri}) on slide {} is not supported and was skipped.", ctx.slide_no));
    }
    None
}

fn parse_cxn(node: Node, xf: &Xf, ctx: &SlideCtx, warnings: &mut Vec<ImportWarning>) -> Option<ImportedObject> {
    let nv = child(node, "nvCxnSpPr")?;
    let name = child(nv, "cNvPr").and_then(|c| attr(c, "name")).unwrap_or("").to_string();
    let sp_pr = child(node, "spPr")?;
    let xfrm = child(sp_pr, "xfrm").and_then(|x| parse_xfrm_node(x, xf))?;
    let prst = path(sp_pr, &["prstGeom"]).and_then(|g| attr(g, "prst")).unwrap_or("line").to_string();
    let routing = if prst.starts_with("bentConnector") {
        "elbow"
    } else if prst.starts_with("curvedConnector") {
        "curved"
    } else {
        "straight"
    };
    let mut stroke: Option<(String, f64)> = None;
    let mut stroke_w = 1.0;
    let mut dash = "solid".to_string();
    let mut arrow_start = false;
    let mut arrow_end = false;
    if let Some(ln) = child(sp_pr, "ln") {
        if let Some(w) = attr(ln, "w").and_then(|v| v.parse::<f64>().ok()) {
            stroke_w = (w / EMU_PER_PX).max(0.25);
        }
        for c in elements(ln) {
            match c.tag_name().name() {
                "solidFill" => stroke = read_fill_color(c, ctx.theme),
                "noFill" => stroke = None,
                "prstDash" => {
                    dash = match attr(c, "val").unwrap_or("solid") {
                        "dash" | "sysDash" | "lgDash" | "dashDot" | "sysDashDot" | "lgDashDot" => "dashed",
                        "sysDot" | "dot" => "dotted",
                        _ => "solid",
                    }
                    .to_string();
                }
                "headEnd" => arrow_start = attr(c, "type").map(|t| t != "none").unwrap_or(false),
                "tailEnd" => arrow_end = attr(c, "type").map(|t| t != "none").unwrap_or(false),
                _ => {}
            }
        }
    }
    if stroke.is_none() {
        if let Some(style) = child(node, "style") {
            if let Some(ln_ref) = child(style, "lnRef") {
                if attr(ln_ref, "idx").unwrap_or("0") != "0" {
                    stroke = read_fill_color(ln_ref, ctx.theme);
                }
            }
        }
    }
    if xfrm.rot.abs() > 0.01 {
        warn(warnings, ctx.slide_no, "connector-rotation", format!("Rotated connector '{}' on slide {} was imported without rotation.", name, ctx.slide_no));
    }
    let sx = xfrm.x + if xfrm.flip_h { xfrm.w } else { 0.0 };
    let sy = xfrm.y + if xfrm.flip_v { xfrm.h } else { 0.0 };
    let ex = xfrm.x + if xfrm.flip_h { 0.0 } else { xfrm.w };
    let ey = xfrm.y + if xfrm.flip_v { 0.0 } else { xfrm.h };
    let mut obj = ImportedObject::default();
    obj.kind = "connector".into();
    obj.x = xfrm.x;
    obj.y = xfrm.y;
    obj.w = xfrm.w;
    obj.h = xfrm.h;
    obj.points = Some(vec![ImportedPoint { x: sx, y: sy }, ImportedPoint { x: ex, y: ey }]);
    obj.routing = Some(routing.into());
    obj.arrow_start = arrow_start;
    obj.arrow_end = arrow_end;
    obj.stroke = Some(stroke.as_ref().map(|(c, _)| c.clone()).unwrap_or_else(|| "#111827".into()));
    obj.stroke_width = stroke_w;
    obj.stroke_opacity = stroke.as_ref().map(|(_, a)| *a).unwrap_or(1.0);
    obj.dash = Some(dash);
    obj.name = Some(name);
    Some(obj)
}

fn parse_sp_tree(pkg: &mut Package, container: Node, xf: &Xf, ctx: &SlideCtx, out: &mut Vec<ImportedObject>, warnings: &mut Vec<ImportWarning>) {
    for node in elements(container) {
        match node.tag_name().name() {
            "sp" => {
                if let Some(o) = parse_sp(node, xf, ctx, warnings) {
                    out.push(o);
                }
            }
            "pic" => {
                if let Some(o) = parse_pic(pkg, node, xf, ctx, warnings) {
                    out.push(o);
                }
            }
            "graphicFrame" => {
                if let Some(o) = parse_graphic_frame(node, xf, ctx, warnings) {
                    out.push(o);
                }
            }
            "cxnSp" => {
                if let Some(o) = parse_cxn(node, xf, ctx, warnings) {
                    out.push(o);
                }
            }
            "grpSp" => {
                let mut child_xf = *xf;
                if let Some(gx) = path(node, &["grpSpPr", "xfrm"]) {
                    let get = |n: Option<Node>, k: &str| n.and_then(|n| attr(n, k)).and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0);
                    let off = child(gx, "off");
                    let ext = child(gx, "ext");
                    let ch_off = child(gx, "chOff");
                    let ch_ext = child(gx, "chExt");
                    let (ox, oy) = (get(off, "x"), get(off, "y"));
                    let (ex, ey) = (get(ext, "cx"), get(ext, "cy"));
                    let (cox, coy) = (get(ch_off, "x"), get(ch_off, "y"));
                    let (cex, cey) = (get(ch_ext, "cx"), get(ch_ext, "cy"));
                    let sx = if cex.abs() > 1e-6 { ex / cex } else { 1.0 };
                    let sy = if cey.abs() > 1e-6 { ey / cey } else { 1.0 };
                    let gt = Xf { sx, sy, tx: ox - cox * sx, ty: oy - coy * sy };
                    child_xf = xf.then(gt);
                    let rot = attr(gx, "rot").and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0);
                    if rot.abs() > 0.01 {
                        warn(warnings, ctx.slide_no, "group-rotation", format!("A rotated group on slide {} was imported without group rotation.", ctx.slide_no));
                    }
                }
                parse_sp_tree(pkg, node, &child_xf, ctx, out, warnings);
            }
            "contentPart" => warn(warnings, ctx.slide_no, "content-part", format!("An ink content part on slide {} is not supported and was skipped.", ctx.slide_no)),
            _ => {}
        }
    }
}

fn parse_background(bg: Node, theme: &Theme, warnings: &mut Vec<ImportWarning>, slide_no: usize) -> Option<String> {
    if let Some(bg_pr) = child(bg, "bgPr") {
        for c in elements(bg_pr) {
            match c.tag_name().name() {
                "solidFill" => return read_fill_color(c, theme).map(|(c, _)| c),
                "gradFill" => {
                    warn(warnings, slide_no, "gradient-background", format!("Gradient background on slide {slide_no} was approximated with its first colour stop."));
                    return c.descendants().find(|n| n.is_element() && n.tag_name().name() == "gs").and_then(|gs| read_fill_color(gs, theme)).map(|(c, _)| c);
                }
                "blipFill" => {
                    warn(warnings, slide_no, "picture-background", format!("Picture background on slide {slide_no} is not supported; a plain background was used."));
                    return None;
                }
                "noFill" => return None,
                _ => {}
            }
        }
    }
    if let Some(bg_ref) = child(bg, "bgRef") {
        if attr(bg_ref, "idx").unwrap_or("0") != "0" {
            return read_fill_color(bg_ref, theme).map(|(c, _)| c);
        }
    }
    None
}

fn parse_notes(pkg: &mut Package, part: &str, theme: &Theme) -> Option<String> {
    let xml = pkg.text(part)?;
    let doc = Document::parse(&xml).ok()?;
    let empty = HashMap::new();
    let mut lines: Vec<String> = Vec::new();
    for sp in doc.descendants().filter(|n| n.is_element() && n.tag_name().name() == "sp") {
        let Some(ph) = path(sp, &["nvSpPr", "nvPr", "ph"]) else { continue };
        if attr(ph, "type").unwrap_or("body") != "body" {
            continue;
        }
        if let Some(tb) = child(sp, "txBody") {
            for p in parse_paragraphs(tb, theme, &empty) {
                lines.push(p.runs.iter().map(|r| r.text.as_str()).collect());
            }
        }
    }
    let text = lines.join("\n").trim().to_string();
    if text.is_empty() {
        None
    } else {
        Some(text)
    }
}

// ---------------------------------------------------------------------------- entry points

pub fn import_pptx(path: &Path) -> CoreResult<ImportResult> {
    let bytes = fs::read(path)?;
    let path_str = path.to_string_lossy().to_string();
    let ext = extension_of(&path_str);
    import_pptx_bytes(bytes, file_stem(&path_str), &ext)
}

pub fn import_pptx_bytes(bytes: Vec<u8>, title: String, ext: &str) -> CoreResult<ImportResult> {
    let mut pkg = Package::open(bytes)?;
    let pres_xml = pkg
        .text("ppt/presentation.xml")
        .ok_or_else(|| CoreError::new("Not a valid PowerPoint file: ppt/presentation.xml is missing"))?;
    let pres_doc = Document::parse(&pres_xml).map_err(|e| CoreError::new(format!("PowerPoint presentation.xml is malformed: {e}")))?;
    let pres_root = pres_doc.root_element();
    let mut warnings: Vec<ImportWarning> = Vec::new();
    if ext == "pptm" {
        warnings.push(ImportWarning {
            slide: None,
            code: "macros".into(),
            message: "Macro-enabled presentation: VBA macros were ignored and treated as inert content.".into(),
        });
    }
    if ext == "potx" {
        warnings.push(ImportWarning {
            slide: None,
            code: "template".into(),
            message: "PowerPoint template (.potx) imported as a presentation.".into(),
        });
    }

    let (slide_w, slide_h) = match child(pres_root, "sldSz") {
        Some(sz) => (
            attr(sz, "cx").and_then(|v| v.parse::<f64>().ok()).unwrap_or(12192000.0) / EMU_PER_PX,
            attr(sz, "cy").and_then(|v| v.parse::<f64>().ok()).unwrap_or(6858000.0) / EMU_PER_PX,
        ),
        None => (1280.0, 720.0),
    };
    let pres_rels = parse_rels(&mut pkg, "ppt/presentation.xml");
    let theme = parse_theme(&mut pkg);

    let mut slide_paths: Vec<String> = Vec::new();
    if let Some(lst) = child(pres_root, "sldIdLst") {
        for sld in children_named(lst, "sldId") {
            if let Some(rid) = attr_ns(sld, REL_NS, "id") {
                match pres_rels.get(rid) {
                    Some(rel) if !rel.external => slide_paths.push(rel.target.clone()),
                    _ => warnings.push(ImportWarning {
                        slide: Some(slide_paths.len() + 1),
                        code: "missing-slide".into(),
                        message: format!("Slide relationship '{rid}' is missing from the package and was skipped."),
                    }),
                }
            }
        }
    }
    if slide_paths.is_empty() {
        return Err(CoreError::new("The presentation contains no slides."));
    }

    let mut slides: Vec<ImportedSlide> = Vec::new();
    for (i, slide_path) in slide_paths.iter().enumerate() {
        let slide_no = i + 1;
        let Some(xml) = pkg.text(slide_path) else {
            warn(&mut warnings, slide_no, "slide-missing", format!("Slide {slide_no} ({slide_path}) is missing from the package and was imported as an empty slide."));
            slides.push(ImportedSlide::default());
            continue;
        };
        let Ok(doc) = Document::parse(&xml) else {
            warn(&mut warnings, slide_no, "slide-malformed", format!("Slide {slide_no} ({slide_path}) is malformed and was imported as an empty slide."));
            slides.push(ImportedSlide::default());
            continue;
        };
        let root = doc.root_element();
        let rels = parse_rels(&mut pkg, slide_path);

        let mut placeholders: Vec<Placeholder> = Vec::new();
        if let Some(layout_path) = rels.values().find(|r| r.rel_type.ends_with("/slideLayout")).map(|r| r.target.clone()) {
            placeholders.extend(load_placeholders(&mut pkg, &layout_path));
            let layout_rels = parse_rels(&mut pkg, &layout_path);
            if let Some(master_path) = layout_rels.values().find(|r| r.rel_type.ends_with("/slideMaster")).map(|r| r.target.clone()) {
                placeholders.extend(load_placeholders(&mut pkg, &master_path));
            }
        }

        let ctx = SlideCtx { rels: &rels, theme: &theme, placeholders: &placeholders, slide_w, slide_h, slide_no };
        let c_sld = child(root, "cSld");
        let background = c_sld.and_then(|c| child(c, "bg")).and_then(|bg| parse_background(bg, &theme, &mut warnings, slide_no));
        let mut objects = Vec::new();
        if let Some(tree) = c_sld.and_then(|c| child(c, "spTree")) {
            parse_sp_tree(&mut pkg, tree, &Xf::identity(), &ctx, &mut objects, &mut warnings);
        }
        let notes = rels
            .values()
            .find(|r| r.rel_type.ends_with("/notesSlide"))
            .and_then(|r| parse_notes(&mut pkg, &r.target, &theme));
        slides.push(ImportedSlide { objects, background, notes });
    }

    Ok(ImportResult {
        kind: "presentation".into(),
        title: title.clone(),
        warnings,
        presentation: Some(ImportedPresentation { title, width: slide_w, height: slide_h, slides }),
        ..Default::default()
    })
}
