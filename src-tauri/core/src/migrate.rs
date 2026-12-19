//! Versioned document migration. Documents move forward through explicit steps:
//! v0 (legacy flat elements) -> v1 (paged) -> v2 (workspaces, layers, assets, settings, meta).

use crate::error::{CoreError, CoreResult};
use crate::fsutil::now_ms;
use serde_json::{json, Map, Value};

pub const CURRENT_VERSION: u64 = 2;

fn map_workspace(name: &str) -> &'static str {
    match name {
        "whiteboard" | "board" | "canvas" => "whiteboard",
        "notebook" | "notes" | "pages" => "notebook",
        "presentation" | "slides" => "presentation",
        "pdf" | "pdf-annotation" | "annotation" => "pdf",
        _ => "whiteboard",
    }
}

/// Migrate any supported document version to the current version.
pub fn migrate_document(mut value: Value) -> CoreResult<Value> {
    let map = value
        .as_object_mut()
        .ok_or_else(|| CoreError::new("Document is not a JSON object"))?;

    if let Some(format) = map.get("format").and_then(Value::as_str) {
        if format != "sketrix" {
            return Err(CoreError::new(format!(
                "Unsupported document format '{format}'. Only Sketrix documents can be opened."
            )));
        }
    }

    let version = map.get("version").and_then(Value::as_u64).unwrap_or(0);
    if version > CURRENT_VERSION {
        return Err(CoreError::new(format!(
            "This document uses format version {version}, but this version of Sketrix supports up to version {CURRENT_VERSION}. Update Sketrix to open it."
        )));
    }

    if version == 0 {
        migrate_v0_to_v1(map)?;
    }
    let version = map.get("version").and_then(Value::as_u64).unwrap_or(1);
    if version == 1 {
        migrate_v1_to_v2(map)?;
    }
    normalize(map)?;
    Ok(value)
}

fn default_background() -> Value {
    json!({ "color": "#FFFFFF", "pattern": "none", "gridSize": 24, "gridColor": "#D4D4D8" })
}

fn default_layer() -> Value {
    json!({ "id": "layer-1", "name": "Layer 1", "visible": true, "locked": false, "opacity": 1.0 })
}

fn bounds_of_points(points: &[Value]) -> (f64, f64, f64, f64) {
    let mut min_x = f64::MAX;
    let mut min_y = f64::MAX;
    let mut max_x = f64::MIN;
    let mut max_y = f64::MIN;
    for p in points {
        let x = p.get("x").and_then(Value::as_f64).unwrap_or(0.0);
        let y = p.get("y").and_then(Value::as_f64).unwrap_or(0.0);
        min_x = min_x.min(x);
        min_y = min_y.min(y);
        max_x = max_x.max(x);
        max_y = max_y.max(y);
    }
    if min_x > max_x {
        return (0.0, 0.0, 0.0, 0.0);
    }
    (min_x, min_y, max_x - min_x, max_y - min_y)
}

fn normalize_points(raw: &Value) -> Vec<Value> {
    let mut out = Vec::new();
    if let Some(arr) = raw.as_array() {
        for item in arr {
            if let Some(pair) = item.as_array() {
                if pair.len() >= 2 {
                    out.push(json!({
                        "x": pair[0].as_f64().unwrap_or(0.0),
                        "y": pair[1].as_f64().unwrap_or(0.0),
                        "p": pair.get(2).and_then(Value::as_f64),
                    }));
                }
            } else if item.is_object() {
                out.push(json!({
                    "x": item.get("x").and_then(Value::as_f64).unwrap_or(0.0),
                    "y": item.get("y").and_then(Value::as_f64).unwrap_or(0.0),
                    "p": item.get("p").and_then(Value::as_f64),
                    "t": item.get("t").and_then(Value::as_f64),
                    "tx": item.get("tx").and_then(Value::as_f64),
                    "ty": item.get("ty").and_then(Value::as_f64),
                }));
            }
        }
    }
    out
}

fn migrate_v0_to_v1(map: &mut Map<String, Value>) -> CoreResult<()> {
    let workspace_raw = map
        .get("workspaceType")
        .or_else(|| map.get("workspace"))
        .and_then(Value::as_str)
        .unwrap_or("whiteboard")
        .to_string();
    let workspace = map_workspace(&workspace_raw);
    let width = map.get("pageWidth").or_else(|| map.get("width")).and_then(Value::as_f64).unwrap_or(1280.0);
    let height = map.get("pageHeight").or_else(|| map.get("height")).and_then(Value::as_f64).unwrap_or(720.0);

    let raw_pages: Vec<Value> = if let Some(pages) = map.get("pages").and_then(Value::as_array) {
        pages.clone()
    } else {
        let elements = map.get("elements").cloned().unwrap_or_else(|| json!([]));
        vec![json!({ "id": "page-1", "elements": elements })]
    };

    let mut pages_out = Vec::new();
    for (index, page) in raw_pages.iter().enumerate() {
        let page_id = page
            .get("id")
            .and_then(Value::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| format!("page-{}", index + 1));
        let raw_elements = page
            .get("elements")
            .or_else(|| page.get("objects"))
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let mut objects_out = Vec::new();
        for (el_index, el) in raw_elements.iter().enumerate() {
            let kind = el.get("type").and_then(Value::as_str).unwrap_or("shape");
            let id = el
                .get("id")
                .and_then(Value::as_str)
                .map(str::to_string)
                .unwrap_or_else(|| format!("{}-obj-{}", page_id, el_index + 1));
            let obj = match kind {
                "pen" | "stroke" | "ink" => {
                    let points = normalize_points(el.get("points").unwrap_or(&Value::Null));
                    let (x, y, w, h) = bounds_of_points(&points);
                    json!({
                        "id": id, "type": "stroke", "layerId": "layer-1",
                        "x": x, "y": y, "width": w, "height": h, "rotation": 0.0, "opacity": 1.0, "locked": false,
                        "points": points,
                        "style": {
                            "tool": "ballpoint",
                            "color": el.get("color").and_then(Value::as_str).unwrap_or("#111827"),
                            "width": el.get("thickness").or_else(|| el.get("width")).and_then(Value::as_f64).unwrap_or(2.0),
                            "opacity": el.get("opacity").and_then(Value::as_f64).unwrap_or(1.0),
                            "smoothing": 0.5, "stabilization": 0.2
                        }
                    })
                }
                "text" => {
                    let text = el.get("text").and_then(Value::as_str).unwrap_or("").to_string();
                    let paragraphs: Vec<Value> = text
                        .split('\n')
                        .map(|line| json!({ "runs": [{ "text": line }], "align": "left", "list": "none", "lineHeight": 1.35 }))
                        .collect();
                    json!({
                        "id": id, "type": "text", "layerId": "layer-1",
                        "x": el.get("x").and_then(Value::as_f64).unwrap_or(0.0),
                        "y": el.get("y").and_then(Value::as_f64).unwrap_or(0.0),
                        "width": el.get("width").and_then(Value::as_f64).unwrap_or(240.0),
                        "height": el.get("height").and_then(Value::as_f64).unwrap_or(48.0),
                        "rotation": 0.0, "opacity": 1.0, "locked": false,
                        "content": { "paragraphs": paragraphs },
                        "style": {
                            "fontFamily": "Inter", "fontSize": el.get("fontSize").and_then(Value::as_f64).unwrap_or(18.0),
                            "color": el.get("color").and_then(Value::as_str).unwrap_or("#111827"),
                            "bold": false, "italic": false, "underline": false,
                            "align": "left", "lineHeight": 1.35, "letterSpacing": 0.0,
                            "backgroundColor": null, "padding": 4.0
                        }
                    })
                }
                _ => {
                    let mut obj = el.as_object().cloned().unwrap_or_default();
                    obj.insert("id".into(), Value::String(id));
                    obj.insert("type".into(), Value::String(if kind == "rect" { "shape".into() } else { kind.to_string() }));
                    obj.insert("layerId".into(), Value::String("layer-1".into()));
                    Value::Object(obj)
                }
            };
            objects_out.push(obj);
        }
        pages_out.push(json!({
            "id": page_id,
            "title": page.get("title").cloned().unwrap_or(Value::Null),
            "background": page.get("background").cloned().unwrap_or_else(default_background),
            "objects": objects_out,
            "notes": page.get("notes").cloned().unwrap_or(Value::Null)
        }));
    }

    let old_title = map.get("title").cloned().unwrap_or(Value::String("Untitled".into()));
    let id = map
        .get("id")
        .cloned()
        .unwrap_or_else(|| Value::String(format!("doc-{}", now_ms())));
    map.insert("format".into(), Value::String("sketrix".into()));
    map.insert("version".into(), json!(1));
    map.insert("id".into(), id);
    map.insert("title".into(), old_title);
    map.insert("workspaceType".into(), Value::String(workspace.to_string()));
    map.insert("pageWidth".into(), json!(width));
    map.insert("pageHeight".into(), json!(height));
    map.insert("pages".into(), Value::Array(pages_out));
    map.remove("elements");
    Ok(())
}

fn migrate_v1_to_v2(map: &mut Map<String, Value>) -> CoreResult<()> {
    let workspace_raw = map
        .get("workspaceType")
        .or_else(|| map.get("workspace"))
        .and_then(Value::as_str)
        .unwrap_or("whiteboard")
        .to_string();
    let workspace = map_workspace(&workspace_raw);
    let width = map.get("pageWidth").or_else(|| map.get("width")).and_then(Value::as_f64).unwrap_or(1280.0);
    let height = map.get("pageHeight").or_else(|| map.get("height")).and_then(Value::as_f64).unwrap_or(720.0);

    let mut pages = map.get("pages").cloned().unwrap_or_else(|| json!([]));
    if let Some(arr) = pages.as_array_mut() {
        for page in arr.iter_mut() {
            if let Some(p) = page.as_object_mut() {
                if !p.contains_key("objects") {
                    let elements = p.remove("elements").unwrap_or_else(|| json!([]));
                    p.insert("objects".into(), elements);
                }
            }
        }
    } else {
        return Err(CoreError::new("Document pages must be an array"));
    }

    let created_at = map
        .get("createdAt")
        .or_else(|| map.get("created_at"))
        .cloned()
        .unwrap_or_else(|| json!(now_ms()));
    let updated_at = map
        .get("updatedAt")
        .or_else(|| map.get("updated_at"))
        .cloned()
        .unwrap_or_else(|| json!(now_ms()));

    map.remove("workspaceType");
    map.remove("pageWidth");
    map.remove("pageHeight");
    map.remove("elements");
    map.remove("createdAt");
    map.remove("updatedAt");
    map.insert("format".into(), Value::String("sketrix".into()));
    map.insert("version".into(), json!(2));
    map.insert("workspace".into(), Value::String(workspace.to_string()));
    map.insert("width".into(), json!(width));
    map.insert("height".into(), json!(height));
    map.insert("infinite".into(), json!(workspace == "whiteboard"));
    map.insert("pages".into(), pages);
    map.insert("layers".into(), Value::Array(vec![default_layer()]));
    map.insert("assets".into(), json!({}));
    map.insert(
        "settings".into(),
        json!({ "gridSnap": false, "objectSnap": true, "defaultFont": "Inter", "autosaveSeconds": 30 }),
    );
    map.insert(
        "meta".into(),
        json!({ "createdAt": created_at, "updatedAt": updated_at, "appVersion": "0.1.0", "createdWith": "Sketrix" }),
    );
    Ok(())
}

fn ensure_object_defaults(kind: &str, obj: &mut Map<String, Value>, layer_id: &str) {
    obj.entry("layerId").or_insert_with(|| Value::String(layer_id.to_string()));
    obj.entry("x").or_insert(json!(0.0));
    obj.entry("y").or_insert(json!(0.0));
    obj.entry("width").or_insert(json!(0.0));
    obj.entry("height").or_insert(json!(0.0));
    obj.entry("rotation").or_insert(json!(0.0));
    obj.entry("opacity").or_insert(json!(1.0));
    obj.entry("locked").or_insert(json!(false));
    match kind {
        "stroke" => {
            obj.entry("points").or_insert(json!([]));
            let style = obj.entry("style").or_insert_with(|| json!({}));
            if let Some(s) = style.as_object_mut() {
                s.entry("tool").or_insert(json!("ballpoint"));
                s.entry("color").or_insert(json!("#111827"));
                s.entry("width").or_insert(json!(2.0));
                s.entry("opacity").or_insert(json!(1.0));
                s.entry("smoothing").or_insert(json!(0.5));
                s.entry("stabilization").or_insert(json!(0.2));
            }
        }
        "shape" => {
            obj.entry("shape").or_insert(json!("rectangle"));
            let style = obj.entry("style").or_insert_with(|| json!({}));
            if let Some(s) = style.as_object_mut() {
                s.entry("fill").or_insert(Value::Null);
                s.entry("fillOpacity").or_insert(json!(1.0));
                s.entry("stroke").or_insert(json!("#111827"));
                s.entry("strokeWidth").or_insert(json!(2.0));
                s.entry("opacity").or_insert(json!(1.0));
                s.entry("dash").or_insert(json!("solid"));
            }
        }
        "text" => {
            obj.entry("content").or_insert_with(|| json!({ "paragraphs": [] }));
            let style = obj.entry("style").or_insert_with(|| json!({}));
            if let Some(s) = style.as_object_mut() {
                s.entry("fontFamily").or_insert(json!("Inter"));
                s.entry("fontSize").or_insert(json!(18.0));
                s.entry("color").or_insert(json!("#111827"));
                s.entry("bold").or_insert(json!(false));
                s.entry("italic").or_insert(json!(false));
                s.entry("underline").or_insert(json!(false));
                s.entry("align").or_insert(json!("left"));
                s.entry("lineHeight").or_insert(json!(1.35));
                s.entry("letterSpacing").or_insert(json!(0.0));
                s.entry("backgroundColor").or_insert(Value::Null);
                s.entry("padding").or_insert(json!(4.0));
            }
        }
        "sticky" => {
            obj.entry("text").or_insert(json!(""));
            let style = obj.entry("style").or_insert_with(|| json!({}));
            if let Some(s) = style.as_object_mut() {
                s.entry("fill").or_insert(json!("#FEF3C7"));
                s.entry("textColor").or_insert(json!("#1F2937"));
                s.entry("fontSize").or_insert(json!(16.0));
                s.entry("fontFamily").or_insert(json!("Inter"));
            }
        }
        "image" => {
            obj.entry("assetId").or_insert(json!(""));
            obj.entry("naturalWidth").or_insert(json!(100.0));
            obj.entry("naturalHeight").or_insert(json!(100.0));
        }
        "connector" => {
            obj.entry("start").or_insert(json!({ "x": 0.0, "y": 0.0 }));
            obj.entry("end").or_insert(json!({ "x": 0.0, "y": 0.0 }));
            obj.entry("routing").or_insert(json!("straight"));
            obj.entry("arrowStart").or_insert(json!(false));
            obj.entry("arrowEnd").or_insert(json!(true));
            let style = obj.entry("style").or_insert_with(|| json!({}));
            if let Some(s) = style.as_object_mut() {
                s.entry("color").or_insert(json!("#111827"));
                s.entry("width").or_insert(json!(2.0));
                s.entry("opacity").or_insert(json!(1.0));
                s.entry("dash").or_insert(json!("solid"));
            }
        }
        "table" => {
            obj.entry("rows").or_insert_with(|| json!([["", ""], ["", ""]]));
            let style = obj.entry("style").or_insert_with(|| json!({}));
            if let Some(s) = style.as_object_mut() {
                s.entry("borderColor").or_insert(json!("#D4D4D8"));
                s.entry("headerFill").or_insert(json!("#F4F4F5"));
                s.entry("cellFill").or_insert(json!("#FFFFFF"));
                s.entry("textColor").or_insert(json!("#111827"));
                s.entry("fontSize").or_insert(json!(14.0));
                s.entry("fontFamily").or_insert(json!("Inter"));
            }
        }
        _ => {}
    }
}

fn normalize(map: &mut Map<String, Value>) -> CoreResult<()> {
    map.insert("format".into(), Value::String("sketrix".into()));
    map.insert("version".into(), json!(CURRENT_VERSION));
    if map.get("id").and_then(Value::as_str).map(str::is_empty).unwrap_or(true) {
        map.insert("id".into(), Value::String(format!("doc-{}", now_ms())));
    }
    if !map.get("title").is_some_and(Value::is_string) {
        map.insert("title".into(), Value::String("Untitled".into()));
    }
    let workspace = map.get("workspace").and_then(Value::as_str).unwrap_or("whiteboard").to_string();
    let workspace = map_workspace(&workspace);
    map.insert("workspace".into(), Value::String(workspace.to_string()));
    map.entry("width").or_insert(json!(1280.0));
    map.entry("height").or_insert(json!(720.0));
    map.entry("infinite").or_insert(json!(workspace == "whiteboard"));

    if !map.get("layers").is_some_and(|l| l.as_array().is_some_and(|a| !a.is_empty())) {
        map.insert("layers".into(), Value::Array(vec![default_layer()]));
    }
    let layer_ids: Vec<String> = map
        .get("layers")
        .and_then(Value::as_array)
        .map(|layers| {
            layers
                .iter()
                .filter_map(|l| l.get("id").and_then(Value::as_str).map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    let first_layer = layer_ids.first().cloned().unwrap_or_else(|| "layer-1".into());
    if let Some(layers) = map.get_mut("layers").and_then(Value::as_array_mut) {
        for (i, layer) in layers.iter_mut().enumerate() {
            if let Some(l) = layer.as_object_mut() {
                l.entry("id").or_insert_with(|| json!(format!("layer-{}", i + 1)));
                l.entry("name").or_insert_with(|| json!(format!("Layer {}", i + 1)));
                l.entry("visible").or_insert(json!(true));
                l.entry("locked").or_insert(json!(false));
                l.entry("opacity").or_insert(json!(1.0));
            }
        }
    }

    let pages = map
        .get_mut("pages")
        .and_then(Value::as_array_mut)
        .ok_or_else(|| CoreError::new("Document pages must be an array"))?;
    if pages.is_empty() {
        return Err(CoreError::new("Document has no pages"));
    }
    for (index, page) in pages.iter_mut().enumerate() {
        let p = page
            .as_object_mut()
            .ok_or_else(|| CoreError::new(format!("Page {} is not an object", index + 1)))?;
        p.entry("id").or_insert_with(|| json!(format!("page-{}", index + 1)));
        let bg = p.entry("background").or_insert_with(default_background);
        if let Some(b) = bg.as_object_mut() {
            b.entry("color").or_insert(json!("#FFFFFF"));
            b.entry("pattern").or_insert(json!("none"));
            b.entry("gridSize").or_insert(json!(24));
            b.entry("gridColor").or_insert(json!("#D4D4D8"));
        }
        let objects = p.entry("objects").or_insert_with(|| json!([])).as_array_mut();
        if let Some(objects) = objects {
            for object in objects.iter_mut() {
                let Some(o) = object.as_object_mut() else { continue };
                let kind = o.get("type").and_then(Value::as_str).unwrap_or("").to_string();
                let layer_ok = o
                    .get("layerId")
                    .and_then(Value::as_str)
                    .is_some_and(|id| layer_ids.iter().any(|l| l == id));
                if !layer_ok {
                    o.insert("layerId".into(), Value::String(first_layer.clone()));
                }
                ensure_object_defaults(&kind, o, &first_layer);
            }
        }
    }

    map.entry("assets").or_insert_with(|| json!({}));
    let settings = map.entry("settings").or_insert_with(|| json!({}));
    if let Some(s) = settings.as_object_mut() {
        s.entry("gridSnap").or_insert(json!(false));
        s.entry("objectSnap").or_insert(json!(true));
        s.entry("defaultFont").or_insert(json!("Inter"));
        s.entry("autosaveSeconds").or_insert(json!(30));
    }
    let meta = map.entry("meta").or_insert_with(|| json!({}));
    if let Some(m) = meta.as_object_mut() {
        m.entry("createdAt").or_insert_with(|| json!(now_ms()));
        m.entry("updatedAt").or_insert_with(|| json!(now_ms()));
        m.entry("appVersion").or_insert(json!("0.1.0"));
        m.entry("createdWith").or_insert(json!("Sketrix"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::document::validate_document;

    #[test]
    fn migrates_v0_legacy_document() {
        let legacy = json!({
            "format": "sketrix",
            "workspaceType": "board",
            "pageWidth": 1600,
            "pageHeight": 900,
            "title": "Legacy board",
            "pages": [{
                "id": "p1",
                "elements": [
                    { "type": "pen", "points": [[10, 10], [50, 60], [90, 20]], "color": "#ff0000", "thickness": 4 },
                    { "type": "text", "text": "Hello\nWorld", "x": 100, "y": 50, "fontSize": 24 },
                    { "type": "shape", "shape": "rectangle", "x": 5, "y": 6, "width": 30, "height": 40 }
                ]
            }]
        });
        let migrated = migrate_document(legacy).unwrap();
        assert_eq!(migrated["version"], json!(2));
        assert_eq!(migrated["workspace"], json!("whiteboard"));
        assert_eq!(migrated["width"], json!(1600.0));
        assert_eq!(migrated["infinite"], json!(true));
        let objects = migrated["pages"][0]["objects"].as_array().unwrap();
        assert_eq!(objects.len(), 3);
        assert_eq!(objects[0]["type"], json!("stroke"));
        assert_eq!(objects[0]["style"]["color"], json!("#ff0000"));
        assert_eq!(objects[0]["width"], json!(80.0));
        assert_eq!(objects[1]["content"]["paragraphs"].as_array().unwrap().len(), 2);
        assert_eq!(objects[2]["type"], json!("shape"));
        assert_eq!(objects[2]["layerId"], json!("layer-1"));
        validate_document(&migrated).unwrap();
    }

    #[test]
    fn migrates_v1_to_v2_and_is_idempotent() {
        let v1 = json!({
            "format": "sketrix", "version": 1, "id": "doc-1", "title": "Slides",
            "workspaceType": "slides", "pageWidth": 1280, "pageHeight": 720,
            "createdAt": 1700000000000u64, "updatedAt": 1700000001000u64,
            "pages": [{ "id": "page-1", "objects": [] }]
        });
        let once = migrate_document(v1.clone()).unwrap();
        assert_eq!(once["version"], json!(2));
        assert_eq!(once["workspace"], json!("presentation"));
        assert_eq!(once["infinite"], json!(false));
        assert_eq!(once["layers"][0]["id"], json!("layer-1"));
        assert_eq!(once["meta"]["createdAt"], json!(1700000000000u64));
        assert_eq!(once["pages"][0]["background"]["color"], json!("#FFFFFF"));
        let twice = migrate_document(once.clone()).unwrap();
        assert_eq!(once, twice);
        validate_document(&twice).unwrap();
    }

    #[test]
    fn rejects_newer_and_foreign_documents() {
        let newer = json!({ "format": "sketrix", "version": 99, "pages": [] });
        assert!(migrate_document(newer).is_err());
        let foreign = json!({ "format": "other-app", "version": 1 });
        assert!(migrate_document(foreign).is_err());
        let not_object = json!([1, 2, 3]);
        assert!(migrate_document(not_object).is_err());
    }
}
