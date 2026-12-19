mod commands;

use commands::AppState;
use sketrix_core::storage::Storage;
use std::sync::Mutex;
use tauri::Manager;

/// Application entry point. The Rust core stays independent of Tauri; this layer only
/// wires the storage engine into Tauri state and exposes commands to the frontend.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let dir = app.path().app_data_dir().expect("Sketrix could not resolve its app data directory");
            let storage = Storage::open(&dir).expect("Sketrix could not open its local storage");
            app.manage(AppState { storage: Mutex::new(storage) });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::app_info,
            commands::read_file_base64,
            commands::save_binary_file,
            commands::import_file,
            commands::save_document,
            commands::open_document,
            commands::list_documents,
            commands::delete_document,
            commands::set_favorite,
            commands::autosave_document,
            commands::list_recovery,
            commands::read_recovery,
            commands::discard_recovery,
            commands::list_backups,
            commands::restore_backup,
            commands::get_preferences,
            commands::set_preference,
            commands::export_document_file,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Sketrix");
}
