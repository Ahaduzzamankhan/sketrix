//! Sketrix core library.
//!
//! This crate is independent of Tauri and React. It owns the document format and
//! migrations, geometry and stroke helpers, SQLite-backed storage, importers
//! (PPTX/PPTX-macro/template, DOCX, text, Markdown, JSON, SVG, images) and exporters
//! (PDF, PPTX, SVG, HTML, Markdown, JSON).

#![recursion_limit = "512"]

pub mod document;
pub mod drawing;
pub mod error;
pub mod export;
pub mod fixtures;
pub mod fsutil;
pub mod importers;
pub mod migrate;
pub mod pdf_out;
pub mod pptx_in;
pub mod pptx_out;
pub mod storage;
pub mod vector_out;

pub use error::{CoreError, CoreResult};
