//! Typed view of the Sketrix document format plus validation helpers.

use crate::error::{CoreError, CoreResult};
use crate::migrate::CURRENT_VERSION;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

pub const WORKSPACES: [&str; 4] = ["whiteboard", "notebook", "presentation", "pdf"];
pub const OBJECT_TYPES: [&str; 7] = ["stroke", "shape", "text", "image", "sticky", "connector", "table"];

fn default_true() -> bool {
    true
}

fn default_one() -> f64 {
    1.0
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocLayer {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default = "default_true")]
    pub visible: bool,
    #[serde(default)]
    pub locked: bool,
    #[serde(default = "default_one")]
    pub opacity: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocPage {
    pub id: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub background: Value,
    #[serde(default)]
    pub objects: Vec<Value>,
    #[serde(default)]
    pub notes: Option<String>,
    #[serde(default)]
    pub pdf: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SketrixDocument {
    pub format: String,
    pub version: u64,
    pub id: String,
    #[serde(default)]
    pub title: String,
    pub workspace: String,
    pub width: f64,
    pub height: f64,
    #[serde(default)]
    pub infinite: bool,
    pub pages: Vec<DocPage>,
    #[serde(default)]
    pub layers: Vec<DocLayer>,
    #[serde(default)]
    pub assets: HashMap<String, Value>,
    #[serde(default)]
    pub settings: Value,
    #[serde(default)]
    pub meta: Value,
}

/// Validate a migrated document value and return its typed shape.
pub fn validate_document(value: &Value) -> CoreResult<SketrixDocument> {
    let doc: SketrixDocument = serde_json::from_value(value.clone())
        .map_err(|e| CoreError::new(format!("Invalid document structure: {e}")))?;

    if doc.format != "sketrix" {
        return Err(CoreError::new(format!("Unsupported document format: {}", doc.format)));
    }
    if doc.version != CURRENT_VERSION {
        return Err(CoreError::new(format!(
            "Document version {} is not current (expected {}). Migrate the document before saving.",
            doc.version, CURRENT_VERSION
        )));
    }
    if doc.id.trim().is_empty() {
        return Err(CoreError::new("Document id is missing"));
    }
    if !WORKSPACES.contains(&doc.workspace.as_str()) {
        return Err(CoreError::new(format!("Unknown workspace type: {}", doc.workspace)));
    }
    if !(doc.width.is_finite() && doc.height.is_finite()) || doc.width <= 0.0 || doc.height <= 0.0 {
        return Err(CoreError::new("Document dimensions must be positive"));
    }
    if doc.width > 1_000_000.0 || doc.height > 1_000_000.0 {
        return Err(CoreError::new("Document dimensions are out of range"));
    }
    if doc.pages.is_empty() {
        return Err(CoreError::new("Document has no pages"));
    }
    if doc.layers.is_empty() {
        return Err(CoreError::new("Document has no layers"));
    }

    let mut layer_ids = HashSet::new();
    for layer in &doc.layers {
        if layer.id.trim().is_empty() || !layer_ids.insert(layer.id.as_str()) {
            return Err(CoreError::new("Document contains an empty or duplicate layer id"));
        }
    }

    let mut page_ids = HashSet::new();
    let mut object_ids = HashSet::new();
    for (page_index, page) in doc.pages.iter().enumerate() {
        if page.id.trim().is_empty() || !page_ids.insert(page.id.as_str()) {
            return Err(CoreError::new(format!("Page {} has an empty or duplicate id", page_index + 1)));
        }
        for (object_index, object) in page.objects.iter().enumerate() {
            let map = object.as_object().ok_or_else(|| {
                CoreError::new(format!("Page {} object {} is not an object", page_index + 1, object_index + 1))
            })?;
            let id = map.get("id").and_then(Value::as_str).unwrap_or("");
            if id.is_empty() || !object_ids.insert(id.to_string()) {
                return Err(CoreError::new(format!(
                    "Page {} contains an object with a missing or duplicate id",
                    page_index + 1
                )));
            }
            let kind = map.get("type").and_then(Value::as_str).unwrap_or("");
            if !OBJECT_TYPES.contains(&kind) {
                return Err(CoreError::new(format!("Object '{id}' has unknown type '{kind}'")));
            }
            let layer_id = map.get("layerId").and_then(Value::as_str).unwrap_or("");
            if !layer_ids.contains(layer_id) {
                return Err(CoreError::new(format!("Object '{id}' references missing layer '{layer_id}'")));
            }
        }
    }

    Ok(doc)
}

/// Extract a short plain-text preview for library search and document cards.
pub fn extract_preview(doc: &SketrixDocument) -> String {
    let mut parts: Vec<String> = Vec::new();
    for page in &doc.pages {
        for object in &page.objects {
            let kind = object.get("type").and_then(Value::as_str).unwrap_or("");
            match kind {
                "text" => {
                    if let Some(paragraphs) = object
                        .get("content")
                        .and_then(|c| c.get("paragraphs"))
                        .and_then(Value::as_array)
                    {
                        for paragraph in paragraphs {
                            if let Some(runs) = paragraph.get("runs").and_then(Value::as_array) {
                                let line: String = runs
                                    .iter()
                                    .filter_map(|r| r.get("text").and_then(Value::as_str))
                                    .collect();
                                if !line.trim().is_empty() {
                                    parts.push(line.trim().to_string());
                                }
                            }
                        }
                    }
                }
                "sticky" => {
                    if let Some(text) = object.get("text").and_then(Value::as_str) {
                        if !text.trim().is_empty() {
                            parts.push(text.trim().to_string());
                        }
                    }
                }
                "shape" => {
                    if let Some(text) = object.get("text").and_then(Value::as_str) {
                        if !text.trim().is_empty() {
                            parts.push(text.trim().to_string());
                        }
                    }
                }
                _ => {}
            }
        }
        if parts.join(" ").chars().count() > 240 {
            break;
        }
    }
    let joined = parts.join(" · ");
    joined.chars().take(240).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fixtures::sample_document_value;

    #[test]
    fn validates_sample_document() {
        let value = sample_document_value();
        let doc = validate_document(&value).unwrap();
        assert_eq!(doc.workspace, "presentation");
        assert_eq!(doc.pages.len(), 2);
        assert!(!extract_preview(&doc).is_empty());
    }

    #[test]
    fn rejects_broken_documents() {
        let mut value = sample_document_value();
        value["pages"][0]["objects"][0]["layerId"] = Value::String("missing-layer".into());
        assert!(validate_document(&value).is_err());

        let mut value = sample_document_value();
        value["pages"] = Value::Array(vec![]);
        assert!(validate_document(&value).is_err());

        let mut value = sample_document_value();
        value["pages"][1]["id"] = value["pages"][0]["id"].clone();
        assert!(validate_document(&value).is_err());
    }
}
