//! Import pipeline: dispatches by file type and returns a normalized, JSON-friendly result.

use crate::error::{CoreError, CoreResult};
use crate::fsutil::{extension_of, file_stem, make_data_url, mime_for_extension};
use crate::migrate::migrate_document;
use crate::pptx_in;
use roxmltree::Document;
use serde::Serialize;
use serde_json::Value;
use std::fs;
use std::io::Read;
use std::path::Path;
use zip::ZipArchive;

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ImportWarning {
    pub slide: Option<usize>,
    pub code: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ImportedRun {
    pub text: String,
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub color: Option<String>,
    pub size: Option<f64>,
    pub family: Option<String>,
    pub link: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedParagraph {
    pub runs: Vec<ImportedRun>,
    pub align: String,
    pub list: String,
    pub line_height: f64,
}

impl Default for ImportedParagraph {
    fn default() -> Self {
        ImportedParagraph { runs: Vec::new(), align: "left".into(), list: "none".into(), line_height: 1.2 }
    }
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ImportedImage {
    pub data_url: String,
    pub mime: String,
    pub name: String,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ImportedCrop {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ImportedPoint {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedObject {
    #[serde(rename = "type")]
    pub kind: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub rotation: f64,
    pub flip_h: bool,
    pub flip_v: bool,
    pub geometry: Option<String>,
    pub fill: Option<String>,
    pub fill_opacity: f64,
    pub stroke: Option<String>,
    pub stroke_width: f64,
    pub stroke_opacity: f64,
    pub dash: Option<String>,
    pub text: Option<String>,
    pub paragraphs: Option<Vec<ImportedParagraph>>,
    pub font_family: Option<String>,
    pub font_size: Option<f64>,
    pub color: Option<String>,
    pub align: Option<String>,
    pub vertical_anchor: Option<String>,
    pub insets: Option<[f64; 4]>,
    pub image: Option<ImportedImage>,
    pub crop: Option<ImportedCrop>,
    pub points: Option<Vec<ImportedPoint>>,
    pub arrow_start: bool,
    pub arrow_end: bool,
    pub routing: Option<String>,
    pub rows: Option<Vec<Vec<String>>>,
    pub col_widths: Option<Vec<f64>>,
    pub row_heights: Option<Vec<f64>>,
    pub name: Option<String>,
}

impl Default for ImportedObject {
    fn default() -> Self {
        ImportedObject {
            kind: String::new(),
            x: 0.0,
            y: 0.0,
            w: 0.0,
            h: 0.0,
            rotation: 0.0,
            flip_h: false,
            flip_v: false,
            geometry: None,
            fill: None,
            fill_opacity: 1.0,
            stroke: None,
            stroke_width: 1.0,
            stroke_opacity: 1.0,
            dash: None,
            text: None,
            paragraphs: None,
            font_family: None,
            font_size: None,
            color: None,
            align: None,
            vertical_anchor: None,
            insets: None,
            image: None,
            crop: None,
            points: None,
            arrow_start: false,
            arrow_end: false,
            routing: None,
            rows: None,
            col_widths: None,
            row_heights: None,
            name: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ImportedSlide {
    pub objects: Vec<ImportedObject>,
    pub background: Option<String>,
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ImportedPresentation {
    pub title: String,
    pub width: f64,
    pub height: f64,
    pub slides: Vec<ImportedSlide>,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ImportedText {
    pub pages: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    pub kind: String,
    pub title: String,
    pub warnings: Vec<ImportWarning>,
    pub presentation: Option<ImportedPresentation>,
    pub text: Option<ImportedText>,
    pub image: Option<ImportedImage>,
    pub svg: Option<String>,
    pub document_json: Option<String>,
}

pub fn import_path(path: &str) -> CoreResult<ImportResult> {
    let p = Path::new(path);
    if !p.exists() {
        return Err(CoreError::new(format!("File not found: {path}")));
    }
    let ext = extension_of(path);
    let title = file_stem(path);
    match ext.as_str() {
        "pptx" | "pptm" | "potx" => pptx_in::import_pptx(p),
        "ppt" => Err(CoreError::new(
            "Legacy binary PowerPoint (.ppt) files are not supported. Open the file in PowerPoint, save it as .pptx, then import it again.",
        )),
        "docx" => import_docx(p, title),
        "txt" | "md" | "markdown" => import_text(p, title),
        "json" | "sketrix" => import_json(p, title),
        "svg" => import_svg(p, title),
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" => import_image(p, title, &ext),
        "pdf" => Err(CoreError::new("PDF files are imported through the PDF viewer pipeline.")),
        other => Err(CoreError::new(format!(
            "Unsupported file type '.{other}'. Supported imports: PDF, PPTX, PPTM, POTX, DOCX, TXT, Markdown, JSON, SVG, PNG, JPEG, WebP and GIF."
        ))),
    }
}

fn import_json(path: &Path, title: String) -> CoreResult<ImportResult> {
    let text = fs::read_to_string(path)?;
    let value: Value = serde_json::from_str(&text)
        .map_err(|e| CoreError::new(format!("The file is not valid JSON: {e}")))?;
    let migrated = migrate_document(value)?;
    let doc_title = migrated
        .get("title")
        .and_then(Value::as_str)
        .filter(|t| !t.trim().is_empty())
        .map(str::to_string)
        .unwrap_or(title);
    Ok(ImportResult {
        kind: "json".into(),
        title: doc_title,
        document_json: Some(serde_json::to_string(&migrated)?),
        ..Default::default()
    })
}

fn import_svg(path: &Path, title: String) -> CoreResult<ImportResult> {
    let text = fs::read_to_string(path)?;
    if !text.contains("<svg") {
        return Err(CoreError::new("The file does not contain an SVG root element."));
    }
    Ok(ImportResult { kind: "svg".into(), title, svg: Some(text), ..Default::default() })
}

fn import_image(path: &Path, title: String, ext: &str) -> CoreResult<ImportResult> {
    let bytes = fs::read(path)?;
    let img = image::load_from_memory(&bytes)
        .map_err(|e| CoreError::new(format!("The image could not be decoded: {e}")))?;
    let (w, h) = (img.width(), img.height());
    let mime = mime_for_extension(ext).to_string();
    let mut warnings = Vec::new();
    if ext == "gif" {
        warnings.push(ImportWarning {
            slide: None,
            code: "gif-animation".into(),
            message: "Animated GIFs are imported as a static first frame in documents and exports.".into(),
        });
    }
    Ok(ImportResult {
        kind: "image".into(),
        title,
        warnings,
        image: Some(ImportedImage {
            data_url: make_data_url(&mime, &bytes),
            mime,
            name: path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
            width: w,
            height: h,
        }),
        ..Default::default()
    })
}

fn import_text(path: &Path, title: String) -> CoreResult<ImportResult> {
    let bytes = fs::read(path)?;
    let text = String::from_utf8_lossy(&bytes).to_string();
    let mut pages: Vec<String> = text
        .split('\u{000c}')
        .flat_map(|chunk| chunk.split("\n---\n"))
        .map(|p| p.trim().to_string())
        .filter(|p| !p.is_empty())
        .collect();
    if pages.is_empty() {
        pages.push(String::new());
    }
    Ok(ImportResult {
        kind: "text".into(),
        title,
        text: Some(ImportedText { pages }),
        ..Default::default()
    })
}

fn import_docx(path: &Path, title: String) -> CoreResult<ImportResult> {
    let bytes = fs::read(path)?;
    let mut zip = ZipArchive::new(std::io::Cursor::new(bytes))
        .map_err(|e| CoreError::new(format!("Not a valid DOCX package: {e}")))?;
    let mut xml = String::new();
    {
        let mut file = zip
            .by_name("word/document.xml")
            .map_err(|_| CoreError::new("Not a valid DOCX file: word/document.xml is missing"))?;
        file.read_to_string(&mut xml)?;
    }
    let doc = Document::parse(&xml).map_err(|e| CoreError::new(format!("DOCX document.xml is malformed: {e}")))?;
    let mut warnings = Vec::new();
    let body = doc
        .root_element()
        .children()
        .find(|n| n.is_element() && n.tag_name().name() == "body")
        .ok_or_else(|| CoreError::new("DOCX document has no body"))?;

    let mut lines: Vec<String> = Vec::new();
    let mut tables = 0usize;
    for node in body.children().filter(|n| n.is_element()) {
        match node.tag_name().name() {
            "p" => {
                let style = node
                    .children()
                    .find(|n| n.is_element() && n.tag_name().name() == "pPr")
                    .and_then(|p| p.children().find(|n| n.is_element() && n.tag_name().name() == "pStyle"))
                    .and_then(|s| s.attributes().find(|a| a.name() == "val").map(|a| a.value().to_string()))
                    .unwrap_or_default();
                let mut text = String::new();
                for run in node.descendants().filter(|n| n.is_element()) {
                    match run.tag_name().name() {
                        "t" => text.push_str(run.text().unwrap_or("")),
                        "tab" => text.push(' '),
                        "br" => text.push('\n'),
                        _ => {}
                    }
                }
                let trimmed = text.trim_end();
                if trimmed.is_empty() {
                    lines.push(String::new());
                    continue;
                }
                let lower = style.to_ascii_lowercase();
                let prefix = if lower == "title" {
                    "# "
                } else if lower.starts_with("heading") || lower.starts_with("heading") {
                    let level = lower.chars().filter(|c| c.is_ascii_digit()).next().and_then(|c| c.to_digit(10)).unwrap_or(1).clamp(1, 3);
                    &"###"[..level as usize]
                } else {
                    ""
                };
                if prefix.is_empty() {
                    lines.push(trimmed.to_string());
                } else {
                    lines.push(format!("{prefix} {trimmed}"));
                }
            }
            "tbl" => {
                tables += 1;
                let mut rows: Vec<Vec<String>> = Vec::new();
                for tr in node.children().filter(|n| n.is_element() && n.tag_name().name() == "tr") {
                    let mut cells = Vec::new();
                    for tc in tr.children().filter(|n| n.is_element() && n.tag_name().name() == "tc") {
                        let cell_text: String = tc
                            .descendants()
                            .filter(|n| n.is_element() && n.tag_name().name() == "t")
                            .filter_map(|n| n.text())
                            .collect::<Vec<_>>()
                            .join(" ");
                        cells.push(cell_text.replace('|', "\\|"));
                    }
                    rows.push(cells);
                }
                if !rows.is_empty() {
                    let cols = rows.iter().map(Vec::len).max().unwrap_or(1);
                    lines.push(String::new());
                    lines.push(format!("| {} |", rows[0].iter().cloned().chain(std::iter::repeat("".into())).take(cols).collect::<Vec<_>>().join(" | ")));
                    lines.push(format!("| {} |", (0..cols).map(|_| "---").collect::<Vec<_>>().join(" | ")));
                    for row in rows.iter().skip(1) {
                        lines.push(format!("| {} |", row.iter().cloned().chain(std::iter::repeat("".into())).take(cols).collect::<Vec<_>>().join(" | ")));
                    }
                    lines.push(String::new());
                }
            }
            _ => {}
        }
    }
    if tables > 0 {
        warnings.push(ImportWarning {
            slide: None,
            code: "docx-tables".into(),
            message: format!("{tables} table(s) were converted to Markdown-style text tables."),
        });
    }
    warnings.push(ImportWarning {
        slide: None,
        code: "docx-formatting".into(),
        message: "DOCX images, headers, footers and advanced formatting are not imported; text and headings are preserved.".into(),
    });

    // Split pages at top-level headings.
    let mut pages: Vec<String> = Vec::new();
    let mut current: Vec<String> = Vec::new();
    for line in lines {
        if line.starts_with("# ") && current.iter().any(|l| !l.trim().is_empty()) {
            pages.push(current.join("\n").trim().to_string());
            current.clear();
        }
        current.push(line);
    }
    if current.iter().any(|l| !l.trim().is_empty()) || pages.is_empty() {
        pages.push(current.join("\n").trim().to_string());
    }
    Ok(ImportResult {
        kind: "text".into(),
        title,
        warnings,
        text: Some(ImportedText { pages }),
        ..Default::default()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fsutil::now_ms;

    fn temp_path(name: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!("sketrix-import-{}-{}", now_ms(), name))
    }

    #[test]
    fn imports_text_markdown_and_json() {
        let p = temp_path("notes.md");
        fs::write(&p, "# Page one\nHello\n---\nSecond page").unwrap();
        let res = import_path(p.to_string_lossy().as_ref()).unwrap();
        assert_eq!(res.kind, "text");
        assert_eq!(res.text.unwrap().pages.len(), 2);
        let _ = fs::remove_file(&p);

        let p = temp_path("legacy.json");
        fs::write(&p, r#"{"format":"sketrix","workspaceType":"board","pages":[{"id":"p1","elements":[{"type":"pen","points":[[0,0],[10,10]]}]}]}"#).unwrap();
        let res = import_path(p.to_string_lossy().as_ref()).unwrap();
        assert_eq!(res.kind, "json");
        let doc: Value = serde_json::from_str(&res.document_json.unwrap()).unwrap();
        assert_eq!(doc["version"], 2);
        assert_eq!(doc["workspace"], "whiteboard");
        let _ = fs::remove_file(&p);
    }

    #[test]
    fn imports_svg_and_rejects_unknown() {
        let p = temp_path("shape.svg");
        fs::write(&p, "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"10\" height=\"10\"></svg>").unwrap();
        let res = import_path(p.to_string_lossy().as_ref()).unwrap();
        assert_eq!(res.kind, "svg");
        assert!(res.svg.unwrap().contains("<svg"));
        let _ = fs::remove_file(&p);

        let p = temp_path("thing.xyz");
        fs::write(&p, "data").unwrap();
        assert!(import_path(p.to_string_lossy().as_ref()).is_err());
        let _ = fs::remove_file(&p);
    }

    #[test]
    fn imports_png_image() {
        let p = temp_path("pixel.png");
        let img = image::RgbaImage::from_pixel(4, 3, image::Rgba([255, 0, 0, 255]));
        img.save(&p).unwrap();
        let res = import_path(p.to_string_lossy().as_ref()).unwrap();
        assert_eq!(res.kind, "image");
        let image = res.image.unwrap();
        assert_eq!((image.width, image.height), (4, 3));
        assert!(image.data_url.starts_with("data:image/png;base64,"));
        let _ = fs::remove_file(&p);
    }
}
