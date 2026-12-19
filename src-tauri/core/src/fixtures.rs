//! Deterministic sample document and export request used by tests, the fixture
//! generator example, and end-to-end fixtures.

use crate::export::{ExportAsset, ExportOptions, ExportPage, ExportRequest};
use crate::fsutil::make_data_url;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::Cursor;

pub fn sample_png_bytes() -> Vec<u8> {
    let mut img = image::RgbaImage::new(96, 64);
    for y in 0..64u32 {
        for x in 0..96u32 {
            let r = (40 + x * 2) as u8;
            let g = (90 + y * 2) as u8;
            let b = (200 + (x + y) / 4) as u8;
            img.put_pixel(x, y, image::Rgba([r, g, b, 255]));
        }
    }
    let mut cursor = Cursor::new(Vec::new());
    image::DynamicImage::ImageRgba8(img).write_to(&mut cursor, image::ImageFormat::Png).unwrap();
    cursor.into_inner()
}

pub fn sample_document_value() -> Value {
    let png = make_data_url("image/png", &sample_png_bytes());
    json!({
        "format": "sketrix",
        "version": 2,
        "id": "doc-sample",
        "title": "Sketrix Sample Deck",
        "workspace": "presentation",
        "width": 1280.0,
        "height": 720.0,
        "infinite": false,
        "layers": [{ "id": "layer-1", "name": "Layer 1", "visible": true, "locked": false, "opacity": 1.0 }],
        "assets": {
            "asset-logo": { "id": "asset-logo", "name": "logo.png", "mime": "image/png", "dataUrl": png }
        },
        "settings": { "gridSnap": false, "objectSnap": true, "defaultFont": "Inter", "autosaveSeconds": 30 },
        "meta": { "createdAt": 1735689600000u64, "updatedAt": 1735689600000u64, "appVersion": "0.1.0", "createdWith": "Sketrix" },
        "pages": [
            {
                "id": "page-1",
                "title": "Quarterly Review",
                "background": { "color": "#FFFFFF", "pattern": "dots", "gridSize": 32, "gridColor": "#E4E4E7" },
                "notes": "Welcome everyone. Walk through the quarterly numbers and thank the team.",
                "objects": [
                    {
                        "id": "obj-title", "type": "text", "layerId": "layer-1",
                        "x": 96.0, "y": 64.0, "width": 780.0, "height": 110.0, "rotation": 0.0, "opacity": 1.0, "locked": false,
                        "content": { "paragraphs": [
                            { "runs": [
                                { "text": "Quarterly ", "bold": true, "color": "#0F172A", "size": 44.0, "family": "Inter" },
                                { "text": "Review", "bold": true, "color": "#2563EB", "size": 44.0, "family": "Inter" }
                            ], "align": "left", "list": "none", "lineHeight": 1.15 },
                            { "runs": [{ "text": "Sketrix sample deck exported from the Rust core", "color": "#64748B", "size": 18.0, "family": "Inter" }], "align": "left", "list": "none", "lineHeight": 1.3 }
                        ] },
                        "style": { "fontFamily": "Inter", "fontSize": 24.0, "color": "#0F172A", "bold": false, "italic": false, "underline": false, "align": "left", "lineHeight": 1.2, "letterSpacing": 0.0, "backgroundColor": null, "padding": 4.0 }
                    },
                    {
                        "id": "obj-card", "type": "shape", "layerId": "layer-1",
                        "x": 96.0, "y": 220.0, "width": 300.0, "height": 170.0, "rotation": 0.0, "opacity": 1.0, "locked": false,
                        "shape": "roundRect", "text": "Revenue up 18%",
                        "style": { "fill": "#DBEAFE", "fillOpacity": 1.0, "stroke": "#2563EB", "strokeWidth": 2.5, "opacity": 1.0, "dash": "solid" }
                    },
                    {
                        "id": "obj-ellipse", "type": "shape", "layerId": "layer-1",
                        "x": 430.0, "y": 220.0, "width": 180.0, "height": 170.0, "rotation": 0.0, "opacity": 1.0, "locked": false,
                        "shape": "ellipse",
                        "style": { "fill": "#DCFCE7", "fillOpacity": 1.0, "stroke": "#16A34A", "strokeWidth": 3.0, "opacity": 1.0, "dash": "dashed" }
                    },
                    {
                        "id": "obj-star", "type": "shape", "layerId": "layer-1",
                        "x": 650.0, "y": 220.0, "width": 150.0, "height": 150.0, "rotation": 12.0, "opacity": 0.9, "locked": false,
                        "shape": "star",
                        "style": { "fill": "#FDE68A", "fillOpacity": 1.0, "stroke": "#D97706", "strokeWidth": 2.0, "opacity": 1.0, "dash": "solid" }
                    },
                    {
                        "id": "obj-stroke", "type": "stroke", "layerId": "layer-1",
                        "x": 96.0, "y": 440.0, "width": 420.0, "height": 110.0, "rotation": 0.0, "opacity": 1.0, "locked": false,
                        "points": [
                            { "x": 96.0, "y": 530.0, "p": 0.4 }, { "x": 150.0, "y": 470.0, "p": 0.6 }, { "x": 210.0, "y": 520.0, "p": 0.7 },
                            { "x": 280.0, "y": 445.0, "p": 0.8 }, { "x": 350.0, "y": 500.0, "p": 0.6 }, { "x": 420.0, "y": 455.0, "p": 0.5 },
                            { "x": 516.0, "y": 540.0, "p": 0.4 }
                        ],
                        "style": { "tool": "fountain", "color": "#7C3AED", "width": 5.0, "opacity": 0.95, "smoothing": 0.6, "stabilization": 0.3 }
                    },
                    {
                        "id": "obj-sticky", "type": "sticky", "layerId": "layer-1",
                        "x": 860.0, "y": 220.0, "width": 200.0, "height": 150.0, "rotation": -2.0, "opacity": 1.0, "locked": false,
                        "text": "Ship the offline-first release",
                        "style": { "fill": "#FEF3C7", "textColor": "#1F2937", "fontSize": 17.0, "fontFamily": "Inter" }
                    },
                    {
                        "id": "obj-image", "type": "image", "layerId": "layer-1",
                        "x": 1100.0, "y": 64.0, "width": 96.0, "height": 64.0, "rotation": 0.0, "opacity": 1.0, "locked": false,
                        "assetId": "asset-logo", "naturalWidth": 96.0, "naturalHeight": 64.0, "mask": "none"
                    },
                    {
                        "id": "obj-connector", "type": "connector", "layerId": "layer-1",
                        "x": 396.0, "y": 300.0, "width": 34.0, "height": 0.0, "rotation": 0.0, "opacity": 1.0, "locked": false,
                        "start": { "x": 396.0, "y": 300.0 }, "end": { "x": 430.0, "y": 300.0 },
                        "routing": "straight", "arrowStart": false, "arrowEnd": true,
                        "style": { "color": "#334155", "width": 2.5, "opacity": 1.0, "dash": "solid" }
                    },
                    {
                        "id": "obj-table", "type": "table", "layerId": "layer-1",
                        "x": 96.0, "y": 580.0, "width": 560.0, "height": 110.0, "rotation": 0.0, "opacity": 1.0, "locked": false,
                        "rows": [["Region", "Revenue", "Growth"], ["North", "$1.2M", "+18%"], ["South", "$0.9M", "+11%"]],
                        "style": { "borderColor": "#CBD5E1", "headerFill": "#F1F5F9", "cellFill": "#FFFFFF", "textColor": "#0F172A", "fontSize": 14.0, "fontFamily": "Inter" }
                    }
                ]
            },
            {
                "id": "page-2",
                "title": "Thank You",
                "background": { "color": "#F8FAFC", "pattern": "none", "gridSize": 24, "gridColor": "#D4D4D8" },
                "notes": "Questions and answers.",
                "objects": [
                    {
                        "id": "obj-thanks", "type": "text", "layerId": "layer-1",
                        "x": 340.0, "y": 270.0, "width": 600.0, "height": 120.0, "rotation": 0.0, "opacity": 1.0, "locked": false,
                        "content": { "paragraphs": [
                            { "runs": [{ "text": "Thank You", "bold": true, "color": "#0F172A", "size": 56.0, "family": "Inter" }], "align": "center", "list": "none", "lineHeight": 1.2 },
                            { "runs": [{ "text": "Questions?", "color": "#2563EB", "size": 24.0, "family": "Inter" }], "align": "center", "list": "none", "lineHeight": 1.4 }
                        ] },
                        "style": { "fontFamily": "Inter", "fontSize": 24.0, "color": "#0F172A", "bold": false, "italic": false, "underline": false, "align": "center", "lineHeight": 1.2, "letterSpacing": 0.0, "backgroundColor": null, "padding": 4.0 }
                    },
                    {
                        "id": "obj-thanks-shape", "type": "shape", "layerId": "layer-1",
                        "x": 520.0, "y": 420.0, "width": 240.0, "height": 60.0, "rotation": 0.0, "opacity": 1.0, "locked": false,
                        "shape": "arrowRight",
                        "style": { "fill": "#2563EB", "fillOpacity": 1.0, "stroke": null, "strokeWidth": 0.0, "opacity": 1.0, "dash": "solid" }
                    }
                ]
            }
        ]
    })
}

pub fn sample_request(format: &str) -> ExportRequest {
    let doc = sample_document_value();
    let mut assets = HashMap::new();
    if let Some(map) = doc["assets"].as_object() {
        for (id, asset) in map {
            assets.insert(
                id.clone(),
                ExportAsset {
                    name: asset["name"].as_str().map(str::to_string),
                    mime: asset["mime"].as_str().unwrap_or("image/png").to_string(),
                    data_url: asset["dataUrl"].as_str().unwrap_or("").to_string(),
                },
            );
        }
    }
    let pages: Vec<ExportPage> = doc["pages"]
        .as_array()
        .map(|pages| {
            pages
                .iter()
                .map(|p| ExportPage {
                    id: p["id"].as_str().unwrap_or("page").to_string(),
                    title: p["title"].as_str().unwrap_or("").to_string(),
                    width: p["background"]["color"].as_str().map(|_| 1280.0).unwrap_or(1280.0),
                    height: 720.0,
                    background: p["background"].clone(),
                    objects: p["objects"].as_array().cloned().unwrap_or_default(),
                    notes: p["notes"].as_str().map(str::to_string),
                    pdf_background: None,
                })
                .collect()
        })
        .unwrap_or_default();
    ExportRequest {
        format: format.to_string(),
        path: String::new(),
        title: doc["title"].as_str().unwrap_or("Untitled").to_string(),
        pages,
        assets,
        options: ExportOptions::default(),
        document_json: if format == "json" { Some(serde_json::to_string_pretty(&doc).unwrap()) } else { None },
    }
}
