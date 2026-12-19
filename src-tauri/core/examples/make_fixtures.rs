//! Writes sample exports used by independent validation (python-pptx / pypdf) and the
//! Playwright end-to-end fixtures.
//!
//! Usage: cargo run -p sketrix-core --example make_fixtures -- [output-dir]

use sketrix_core::export::export_document;
use sketrix_core::fixtures::{sample_document_value, sample_png_bytes, sample_request};
use std::fs;
use std::path::PathBuf;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let dir = std::env::args().nth(1).unwrap_or_else(|| "tests/fixtures".to_string());
    let dir = PathBuf::from(dir);
    fs::create_dir_all(&dir)?;

    let formats: [(&str, &str); 6] = [("pdf", "pdf"), ("pptx", "pptx"), ("svg", "svg"), ("html", "html"), ("markdown", "md"), ("json", "sketrix")];
    for (format, ext) in formats {
        let mut req = sample_request(format);
        req.path = dir.join(format!("sample.{ext}")).to_string_lossy().to_string();
        let result = export_document(&req)?;
        println!("wrote {} ({} bytes)", result.path, result.bytes);
        for warning in &result.warnings {
            println!("  warning: {warning}");
        }
    }

    fs::write(dir.join("sample.png"), sample_png_bytes())?;
    let doc_json = serde_json::to_string_pretty(&sample_document_value())?;
    fs::write(dir.join("sample.sketrix"), doc_json)?;

    // Export -> import round trip smoke check so fixture generation also validates the importer.
    let pptx_path = dir.join("sample.pptx");
    let imported = sketrix_core::importers::import_path(pptx_path.to_string_lossy().as_ref())?;
    let presentation = imported.presentation.ok_or("PPTX import returned no presentation")?;
    println!(
        "round trip: imported {} slides, {} objects, {} warnings",
        presentation.slides.len(),
        presentation.slides.iter().map(|s| s.objects.len()).sum::<usize>(),
        imported.warnings.len()
    );
    for warning in &imported.warnings {
        println!("  import warning: {warning:?}");
    }
    Ok(())
}
