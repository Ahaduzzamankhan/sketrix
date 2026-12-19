//! Tauri command layer. Every command is a thin wrapper around `sketrix-core`.

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use sketrix_core::export::{export_document, ExportRequest, ExportResult};
use sketrix_core::fsutil::atomic_write;
use sketrix_core::importers::{import_path, ImportResult};
use sketrix_core::storage::{BackupEntry, DocumentSummary, OpenDocument, RecoveryEntry, SavedDocument, Storage};
use std::path::Path;
use std::sync::{Mutex, MutexGuard};
use tauri::State;

pub struct AppState {
    pub storage: Mutex<Storage>,
}

fn lock<'a>(state: &'a State<'_, AppState>) -> Result<MutexGuard<'a, Storage>, String> {
    state.storage.lock().map_err(|_| "Local storage is unavailable (lock poisoned). Restart Sketrix.".to_string())
}

#[tauri::command]
pub fn app_info() -> serde_json::Value {
    serde_json::json!({
        "name": "Sketrix",
        "version": env!("CARGO_PKG_VERSION"),
        "platform": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
    })
}

#[tauri::command]
pub fn read_file_base64(path: String) -> Result<String, String> {
    let bytes = std::fs::read(&path).map_err(|e| format!("Could not read '{path}': {e}"))?;
    Ok(BASE64.encode(bytes))
}

#[tauri::command]
pub fn save_binary_file(path: String, base64_data: String) -> Result<(), String> {
    let bytes = BASE64.decode(base64_data).map_err(|e| format!("Invalid binary payload: {e}"))?;
    atomic_write(Path::new(&path), &bytes).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn import_file(path: String) -> Result<ImportResult, String> {
    import_path(&path).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn save_document(state: State<'_, AppState>, document: serde_json::Value, path: Option<String>) -> Result<SavedDocument, String> {
    lock(&state)?.save_document(document, path.as_deref()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn open_document(state: State<'_, AppState>, path: String) -> Result<OpenDocument, String> {
    lock(&state)?.open_document(&path).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_documents(state: State<'_, AppState>, query: Option<String>, sort: Option<String>) -> Result<Vec<DocumentSummary>, String> {
    lock(&state)?.list_documents(query.as_deref(), sort.as_deref()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn delete_document(state: State<'_, AppState>, id: String) -> Result<(), String> {
    lock(&state)?.delete_document(&id).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_favorite(state: State<'_, AppState>, id: String, favorite: bool) -> Result<(), String> {
    lock(&state)?.set_favorite(&id, favorite).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn autosave_document(state: State<'_, AppState>, document: serde_json::Value) -> Result<RecoveryEntry, String> {
    lock(&state)?.write_recovery(document).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_recovery(state: State<'_, AppState>) -> Result<Vec<RecoveryEntry>, String> {
    lock(&state)?.list_recovery().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn read_recovery(state: State<'_, AppState>, document_id: String) -> Result<OpenDocument, String> {
    lock(&state)?.read_recovery(&document_id).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn discard_recovery(state: State<'_, AppState>, document_id: String) -> Result<(), String> {
    lock(&state)?.discard_recovery(&document_id).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_backups(state: State<'_, AppState>, document_id: String) -> Result<Vec<BackupEntry>, String> {
    lock(&state)?.list_backups(&document_id).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn restore_backup(state: State<'_, AppState>, backup_id: String) -> Result<OpenDocument, String> {
    lock(&state)?.restore_backup(&backup_id).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_preferences(state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    lock(&state)?.get_preferences().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_preference(state: State<'_, AppState>, key: String, value: serde_json::Value) -> Result<(), String> {
    lock(&state)?.set_preference(&key, value).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn export_document_file(request: serde_json::Value) -> Result<ExportResult, String> {
    let req: ExportRequest = serde_json::from_value(request).map_err(|e| format!("Invalid export request: {e}"))?;
    export_document(&req).map_err(|e| e.to_string())
}
