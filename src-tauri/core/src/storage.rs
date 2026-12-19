//! SQLite index, workspace files, backups, and crash recovery.
//!
//! Layout inside the application data directory:
//!   sketrix.db                      SQLite index (documents, preferences, assets, recovery, backups)
//!   documents/<id>.sketrix          library documents (versioned JSON, atomic writes)
//!   backups/<doc-id>-<time>.sketrix automatic backup snapshots (last 10 kept per document)
//!   recovery/<doc-id>.json          unsaved autosave snapshots for crash recovery

use crate::document::{extract_preview, validate_document};
use crate::error::{CoreError, CoreResult};
use crate::fsutil::{atomic_write, now_ms};
use crate::migrate::migrate_document;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};

const MAX_BACKUPS: i64 = 10;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentSummary {
    pub id: String,
    pub title: String,
    pub workspace: String,
    pub path: String,
    pub created_at: u64,
    pub updated_at: u64,
    pub opened_at: Option<u64>,
    pub favorite: bool,
    pub page_count: u32,
    pub file_size: u64,
    pub preview: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedDocument {
    pub id: String,
    pub path: String,
    pub title: String,
    pub updated_at: u64,
    pub size: u64,
    pub backups_kept: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenDocument {
    pub doc: Value,
    pub path: Option<String>,
    pub warning: Option<String>,
    pub recovered_from: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryEntry {
    pub document_id: String,
    pub title: String,
    pub workspace: String,
    pub saved_at: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupEntry {
    pub id: String,
    pub document_id: String,
    pub created_at: u64,
    pub path: String,
    pub reason: String,
    pub size: u64,
}

fn sanitize_id(id: &str) -> String {
    let cleaned: String = id
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect();
    if cleaned.is_empty() {
        "document".into()
    } else {
        cleaned
    }
}

pub struct Storage {
    conn: Connection,
    base: PathBuf,
}

impl Storage {
    pub fn open(base: impl AsRef<Path>) -> CoreResult<Self> {
        let base = base.as_ref().to_path_buf();
        fs::create_dir_all(&base)?;
        fs::create_dir_all(base.join("documents"))?;
        fs::create_dir_all(base.join("backups"))?;
        fs::create_dir_all(base.join("recovery"))?;
        let conn = Connection::open(base.join("sketrix.db"))?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS documents (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                workspace TEXT NOT NULL,
                path TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                opened_at INTEGER,
                favorite INTEGER NOT NULL DEFAULT 0,
                page_count INTEGER NOT NULL DEFAULT 1,
                file_size INTEGER NOT NULL DEFAULT 0,
                preview TEXT NOT NULL DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS preferences (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS assets (
                id TEXT NOT NULL,
                document_id TEXT NOT NULL,
                name TEXT NOT NULL,
                mime TEXT NOT NULL,
                size INTEGER NOT NULL,
                created_at INTEGER NOT NULL,
                PRIMARY KEY (document_id, id)
            );
            CREATE TABLE IF NOT EXISTS recovery (
                document_id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                workspace TEXT NOT NULL,
                saved_at INTEGER NOT NULL,
                path TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS backups (
                id TEXT PRIMARY KEY,
                document_id TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                path TEXT NOT NULL,
                reason TEXT NOT NULL
            );
            PRAGMA user_version = 1;",
        )?;
        Ok(Storage { conn, base })
    }

    pub fn base_dir(&self) -> &Path {
        &self.base
    }

    pub fn documents_dir(&self) -> PathBuf {
        self.base.join("documents")
    }

    pub fn backups_dir(&self) -> PathBuf {
        self.base.join("backups")
    }

    pub fn recovery_dir(&self) -> PathBuf {
        self.base.join("recovery")
    }

    fn recovery_path(&self, doc_id: &str) -> PathBuf {
        self.recovery_dir().join(format!("{}.json", sanitize_id(doc_id)))
    }

    // ------------------------------------------------------------------ documents

    pub fn save_document(&mut self, value: Value, path_override: Option<&str>) -> CoreResult<SavedDocument> {
        let value = migrate_document(value)?;
        let doc = validate_document(&value)?;
        let text = serde_json::to_string_pretty(&value)?;
        let id = doc.id.clone();
        let path = match path_override {
            Some(p) if !p.trim().is_empty() => PathBuf::from(p),
            _ => self.documents_dir().join(format!("{}.sketrix", sanitize_id(&id))),
        };

        // Snapshot the previous content before overwriting.
        if path.exists() {
            if let Ok(previous) = fs::read(&path) {
                let created = now_ms();
                let backup_id = format!("{}-{}", sanitize_id(&id), created);
                let backup_path = self.backups_dir().join(format!("{}.sketrix", backup_id));
                let _ = atomic_write(&backup_path, &previous);
                self.conn.execute(
                    "INSERT OR REPLACE INTO backups (id, document_id, created_at, path, reason) VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![backup_id, id, created as i64, backup_path.to_string_lossy().to_string(), "save"],
                )?;
                self.prune_backups(&id)?;
            }
        }

        atomic_write(&path, text.as_bytes())?;

        let now = now_ms();
        let existing_created: Option<i64> = self
            .conn
            .query_row("SELECT created_at FROM documents WHERE id = ?1", params![id], |r| r.get(0))
            .optional()?;
        let created_at = existing_created.unwrap_or(now as i64);
        let preview = extract_preview(&doc);
        self.conn.execute(
            "INSERT INTO documents (id, title, workspace, path, created_at, updated_at, favorite, page_count, file_size, preview)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, COALESCE((SELECT favorite FROM documents WHERE id = ?1), 0), ?7, ?8, ?9)
             ON CONFLICT(id) DO UPDATE SET
               title = excluded.title, workspace = excluded.workspace, path = excluded.path,
               updated_at = excluded.updated_at, page_count = excluded.page_count,
               file_size = excluded.file_size, preview = excluded.preview",
            params![
                id,
                doc.title,
                doc.workspace,
                path.to_string_lossy().to_string(),
                created_at,
                now as i64,
                doc.pages.len() as i64,
                text.len() as i64,
                preview
            ],
        )?;

        // Index embedded assets for reference tracking.
        self.conn.execute("DELETE FROM assets WHERE document_id = ?1", params![id])?;
        for (asset_id, asset) in &doc.assets {
            let name = asset.get("name").and_then(Value::as_str).unwrap_or("");
            let mime = asset.get("mime").and_then(Value::as_str).unwrap_or("");
            let size = asset.get("dataUrl").and_then(Value::as_str).map(|s| s.len() as i64).unwrap_or(0);
            self.conn.execute(
                "INSERT OR REPLACE INTO assets (id, document_id, name, mime, size, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![asset_id, id, name, mime, size, now as i64],
            )?;
        }

        // A successful save clears the crash-recovery snapshot.
        self.discard_recovery(&id)?;

        let backups_kept = self.list_backups(&id)?.len();
        Ok(SavedDocument {
            id,
            path: path.to_string_lossy().to_string(),
            title: doc.title,
            updated_at: now,
            size: text.len() as u64,
            backups_kept,
        })
    }

    fn read_and_migrate_bytes(bytes: &[u8]) -> CoreResult<Value> {
        let raw: Value = serde_json::from_slice(bytes)?;
        let migrated = migrate_document(raw)?;
        validate_document(&migrated)?;
        Ok(migrated)
    }

    pub fn open_document(&mut self, path: &str) -> CoreResult<OpenDocument> {
        let path_ref = Path::new(path);
        let primary_error = match fs::read(path_ref) {
            Ok(bytes) => match Self::read_and_migrate_bytes(&bytes) {
                Ok(doc) => {
                    let id = doc.get("id").and_then(Value::as_str).unwrap_or("").to_string();
                    let _ = self.record_open(&id);
                    return Ok(OpenDocument {
                        doc,
                        path: Some(path.to_string()),
                        warning: None,
                        recovered_from: None,
                    });
                }
                Err(err) => err.to_string(),
            },
            Err(err) => format!("file could not be read: {err}"),
        };

        // Corrupted or missing file: try backups, then the crash recovery snapshot.
        let doc_id = path_ref
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default();

        for backup in self.list_backups(&doc_id)? {
            if let Ok(bytes) = fs::read(&backup.path) {
                if let Ok(doc) = Self::read_and_migrate_bytes(&bytes) {
                    return Ok(OpenDocument {
                        doc,
                        path: Some(path.to_string()),
                        warning: Some(format!(
                            "The document could not be read ({primary_error}). Sketrix restored backup snapshot {} from {}.",
                            backup.id,
                            format_time(backup.created_at)
                        )),
                        recovered_from: Some(format!("backup:{}", backup.id)),
                    });
                }
            }
        }

        let recovery_file = self.recovery_path(&doc_id);
        if recovery_file.exists() {
            if let Ok(bytes) = fs::read(&recovery_file) {
                if let Ok(doc) = Self::read_and_migrate_bytes(&bytes) {
                    return Ok(OpenDocument {
                        doc,
                        path: Some(path.to_string()),
                        warning: Some(format!(
                            "The document could not be read ({primary_error}). Sketrix restored the unsaved autosave snapshot instead."
                        )),
                        recovered_from: Some(format!("recovery:{doc_id}")),
                    });
                }
            }
        }

        Err(CoreError::new(format!(
            "Could not open document '{path}': {primary_error}. No usable backup snapshot was found."
        )))
    }

    pub fn list_documents(&self, query: Option<&str>, sort: Option<&str>) -> CoreResult<Vec<DocumentSummary>> {
        let order = match sort.unwrap_or("recent") {
            "title" => "title COLLATE NOCASE ASC",
            "created" => "created_at DESC",
            "favorite" => "favorite DESC, updated_at DESC",
            _ => "COALESCE(opened_at, updated_at) DESC",
        };
        let sql = format!(
            "SELECT id, title, workspace, path, created_at, updated_at, opened_at, favorite, page_count, file_size, preview
             FROM documents WHERE (?1 = '' OR title LIKE ?2 OR preview LIKE ?2 OR workspace LIKE ?2) ORDER BY {order}"
        );
        let q = query.unwrap_or("").trim().to_string();
        let like = format!("%{q}%");
        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt
            .query_map(params![q, like], |row| {
                Ok(DocumentSummary {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    workspace: row.get(2)?,
                    path: row.get(3)?,
                    created_at: row.get::<_, i64>(4)? as u64,
                    updated_at: row.get::<_, i64>(5)? as u64,
                    opened_at: row.get::<_, Option<i64>>(6)?.map(|v| v as u64),
                    favorite: row.get::<_, i64>(7)? != 0,
                    page_count: row.get::<_, i64>(8)? as u32,
                    file_size: row.get::<_, i64>(9)? as u64,
                    preview: row.get(10)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn get_document(&self, id: &str) -> CoreResult<Option<DocumentSummary>> {
        let all = self.list_documents(None, None)?;
        Ok(all.into_iter().find(|d| d.id == id))
    }

    pub fn record_open(&mut self, id: &str) -> CoreResult<()> {
        self.conn.execute(
            "UPDATE documents SET opened_at = ?1 WHERE id = ?2",
            params![now_ms() as i64, id],
        )?;
        Ok(())
    }

    pub fn set_favorite(&self, id: &str, favorite: bool) -> CoreResult<()> {
        self.conn.execute(
            "UPDATE documents SET favorite = ?1 WHERE id = ?2",
            params![if favorite { 1 } else { 0 }, id],
        )?;
        Ok(())
    }

    pub fn delete_document(&mut self, id: &str) -> CoreResult<()> {
        let path: Option<String> = self
            .conn
            .query_row("SELECT path FROM documents WHERE id = ?1", params![id], |r| r.get(0))
            .optional()?;
        self.conn.execute("DELETE FROM documents WHERE id = ?1", params![id])?;
        self.conn.execute("DELETE FROM assets WHERE document_id = ?1", params![id])?;
        self.discard_recovery(id)?;
        for backup in self.list_backups(id)? {
            let _ = fs::remove_file(&backup.path);
        }
        self.conn.execute("DELETE FROM backups WHERE document_id = ?1", params![id])?;
        if let Some(p) = path {
            let p = PathBuf::from(p);
            // Only remove files that live inside the Sketrix library folder.
            if p.starts_with(self.documents_dir()) {
                let _ = fs::remove_file(p);
            }
        }
        Ok(())
    }

    // ------------------------------------------------------------------ backups

    fn prune_backups(&self, doc_id: &str) -> CoreResult<()> {
        let mut stmt = self
            .conn
            .prepare("SELECT id, path FROM backups WHERE document_id = ?1 ORDER BY created_at DESC")?;
        let rows: Vec<(String, String)> = stmt
            .query_map(params![doc_id], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<Result<Vec<_>, _>>()?;
        for (id, path) in rows.into_iter().skip(MAX_BACKUPS as usize) {
            let _ = fs::remove_file(path);
            self.conn.execute("DELETE FROM backups WHERE id = ?1", params![id])?;
        }
        Ok(())
    }

    pub fn list_backups(&self, doc_id: &str) -> CoreResult<Vec<BackupEntry>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, document_id, created_at, path, reason FROM backups WHERE document_id = ?1 ORDER BY created_at DESC",
        )?;
        let entries = stmt
            .query_map(params![doc_id], |row| {
                let path: String = row.get(3)?;
                Ok(BackupEntry {
                    id: row.get(0)?,
                    document_id: row.get(1)?,
                    created_at: row.get::<_, i64>(2)? as u64,
                    size: fs::metadata(&path).map(|m| m.len()).unwrap_or(0),
                    path,
                    reason: row.get(4)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(entries)
    }

    pub fn restore_backup(&mut self, backup_id: &str) -> CoreResult<OpenDocument> {
        let row: Option<(String, i64)> = self
            .conn
            .query_row("SELECT path, created_at FROM backups WHERE id = ?1", params![backup_id], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .optional()?;
        let (path, created_at) = row.ok_or_else(|| CoreError::new("Backup snapshot not found"))?;
        let bytes = fs::read(&path).map_err(|e| CoreError::new(format!("Backup snapshot is missing: {e}")))?;
        let doc = Self::read_and_migrate_bytes(&bytes)?;
        Ok(OpenDocument {
            doc,
            path: None,
            warning: Some(format!("Restored backup snapshot from {}.", format_time(created_at as u64))),
            recovered_from: Some(format!("backup:{backup_id}")),
        })
    }

    // ------------------------------------------------------------------ recovery

    pub fn write_recovery(&mut self, mut value: Value) -> CoreResult<RecoveryEntry> {
        let map = value
            .as_object_mut()
            .ok_or_else(|| CoreError::new("Autosave payload is not a JSON object"))?;
        map.insert("format".into(), Value::String("sketrix".into()));
        // Autosave payloads come from the current app version; migrate to be safe.
        let value = migrate_document(value)?;
        let doc = validate_document(&value)?;
        let id = doc.id.clone();
        let saved_at = now_ms();
        let path = self.recovery_path(&id);
        let text = serde_json::to_string(&value)?;
        atomic_write(&path, text.as_bytes())?;
        self.conn.execute(
            "INSERT INTO recovery (document_id, title, workspace, saved_at, path) VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(document_id) DO UPDATE SET title = excluded.title, workspace = excluded.workspace,
               saved_at = excluded.saved_at, path = excluded.path",
            params![id, doc.title, doc.workspace, saved_at as i64, path.to_string_lossy().to_string()],
        )?;
        Ok(RecoveryEntry {
            document_id: id,
            title: doc.title,
            workspace: doc.workspace,
            saved_at,
        })
    }

    pub fn list_recovery(&self) -> CoreResult<Vec<RecoveryEntry>> {
        let mut stmt = self
            .conn
            .prepare("SELECT document_id, title, workspace, saved_at FROM recovery ORDER BY saved_at DESC")?;
        let entries = stmt
            .query_map([], |row| {
                Ok(RecoveryEntry {
                    document_id: row.get(0)?,
                    title: row.get(1)?,
                    workspace: row.get(2)?,
                    saved_at: row.get::<_, i64>(3)? as u64,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(entries)
    }

    pub fn read_recovery(&mut self, doc_id: &str) -> CoreResult<OpenDocument> {
        let path = self.recovery_path(doc_id);
        let bytes = fs::read(&path)
            .map_err(|e| CoreError::new(format!("Recovery snapshot for '{doc_id}' is not available: {e}")))?;
        let doc = Self::read_and_migrate_bytes(&bytes)?;
        Ok(OpenDocument {
            doc,
            path: None,
            warning: Some("Restored an unsaved document from the autosave recovery snapshot.".into()),
            recovered_from: Some(format!("recovery:{doc_id}")),
        })
    }

    pub fn discard_recovery(&mut self, doc_id: &str) -> CoreResult<()> {
        let path = self.recovery_path(doc_id);
        if path.exists() {
            let _ = fs::remove_file(path);
        }
        self.conn.execute("DELETE FROM recovery WHERE document_id = ?1", params![doc_id])?;
        Ok(())
    }

    // ------------------------------------------------------------------ preferences

    pub fn get_preferences(&self) -> CoreResult<Value> {
        let mut stmt = self.conn.prepare("SELECT key, value FROM preferences")?;
        let mut map = serde_json::Map::new();
        let rows = stmt.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))?;
        for row in rows {
            let (key, value) = row?;
            map.insert(key, serde_json::from_str(&value).unwrap_or(Value::String(value)));
        }
        Ok(Value::Object(map))
    }

    pub fn set_preference(&self, key: &str, value: Value) -> CoreResult<()> {
        self.conn.execute(
            "INSERT INTO preferences (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value.to_string()],
        )?;
        Ok(())
    }
}

fn format_time(ms: u64) -> String {
    let secs = ms / 1000;
    let days = secs / 86_400;
    let rem = secs % 86_400;
    format!("day {} at {:02}:{:02} UTC", days, rem / 3600, (rem % 3600) / 60)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fixtures::sample_document_value;
    use serde_json::json;

    fn temp_storage(tag: &str) -> (Storage, PathBuf) {
        let dir = std::env::temp_dir().join(format!("sketrix-test-{}-{}", tag, now_ms()));
        let _ = fs::remove_dir_all(&dir);
        let storage = Storage::open(&dir).unwrap();
        (storage, dir)
    }

    #[test]
    fn save_list_open_and_delete_documents() {
        let (mut storage, dir) = temp_storage("docs");
        let mut doc = sample_document_value();
        doc["id"] = json!("doc-test-1");
        doc["title"] = json!("Quarterly review");
        let saved = storage.save_document(doc.clone(), None).unwrap();
        assert!(Path::new(&saved.path).exists());
        assert_eq!(saved.backups_kept, 0);

        let other = json!({
            "format": "sketrix", "version": 2, "id": "doc-test-2", "title": "Physics notes",
            "workspace": "notebook", "width": 794.0, "height": 1123.0, "infinite": false,
            "pages": [{ "id": "p1", "objects": [] }],
            "layers": [{ "id": "layer-1", "name": "Layer 1" }]
        });
        storage.save_document(other, None).unwrap();

        let all = storage.list_documents(None, Some("title")).unwrap();
        assert_eq!(all.len(), 2);
        assert_eq!(all[0].title, "Physics notes");
        assert_eq!(all[1].page_count, 2);
        assert!(!all[1].preview.is_empty());

        let hits = storage.list_documents(Some("quarter"), None).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].id, "doc-test-1");

        storage.set_favorite("doc-test-1", true).unwrap();
        let favs = storage.list_documents(None, Some("favorite")).unwrap();
        assert!(favs[0].favorite);

        let opened = storage.open_document(&saved.path).unwrap();
        assert!(opened.warning.is_none());
        assert_eq!(opened.doc["title"], json!("Quarterly review"));
        assert!(storage.get_document("doc-test-1").unwrap().unwrap().opened_at.is_some());

        storage.delete_document("doc-test-1").unwrap();
        assert!(!Path::new(&saved.path).exists());
        assert!(storage.get_document("doc-test-1").unwrap().is_none());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn creates_backups_and_recovers_corrupted_document() {
        let (mut storage, dir) = temp_storage("recovery");
        let mut doc = sample_document_value();
        doc["id"] = json!("doc-recover");
        doc["title"] = json!("Version one");
        let saved = storage.save_document(doc.clone(), None).unwrap();

        doc["title"] = json!("Version two");
        let saved2 = storage.save_document(doc, None).unwrap();
        assert_eq!(saved2.backups_kept, 1);

        let backups = storage.list_backups("doc-recover").unwrap();
        assert_eq!(backups.len(), 1);

        // Corrupt the main file.
        fs::write(&saved.path, b"{ this is not valid json").unwrap();
        let opened = storage.open_document(&saved.path).unwrap();
        assert_eq!(opened.doc["title"], json!("Version one"));
        assert!(opened.warning.as_ref().unwrap().contains("restored backup"));

        let restored = storage.restore_backup(&backups[0].id).unwrap();
        assert_eq!(restored.doc["title"], json!("Version one"));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn writes_lists_and_discards_recovery_snapshots() {
        let (mut storage, dir) = temp_storage("autosave");
        let mut doc = sample_document_value();
        doc["id"] = json!("doc-crash");
        doc["title"] = json!("Unsaved work");
        let entry = storage.write_recovery(doc.clone()).unwrap();
        assert_eq!(entry.document_id, "doc-crash");
        let list = storage.list_recovery().unwrap();
        assert_eq!(list.len(), 1);

        let recovered = storage.read_recovery("doc-crash").unwrap();
        assert_eq!(recovered.doc["title"], json!("Unsaved work"));

        storage.discard_recovery("doc-crash").unwrap();
        assert!(storage.list_recovery().unwrap().is_empty());
        assert!(storage.read_recovery("doc-crash").is_err());

        // Saving clears the snapshot too.
        storage.write_recovery(doc.clone()).unwrap();
        storage.save_document(doc, None).unwrap();
        assert!(storage.list_recovery().unwrap().is_empty());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn stores_preferences_and_tracks_assets() {
        let (mut storage, dir) = temp_storage("prefs");
        assert_eq!(storage.get_preferences().unwrap(), json!({}));
        storage.set_preference("theme", json!("dark")).unwrap();
        storage.set_preference("panels", json!({ "right": 300 })).unwrap();
        let prefs = storage.get_preferences().unwrap();
        assert_eq!(prefs["theme"], json!("dark"));
        assert_eq!(prefs["panels"]["right"], json!(300));

        let mut doc = sample_document_value();
        doc["id"] = json!("doc-assets");
        let doc = migrate_document(doc).unwrap();
        let asset_count = doc["assets"].as_object().unwrap().len();
        assert!(asset_count >= 1);
        storage.save_document(doc, None).unwrap();
        let count: i64 = storage
            .conn
            .query_row("SELECT COUNT(*) FROM assets WHERE document_id = 'doc-assets'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count as usize, asset_count);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn atomic_write_replaces_existing_file() {
        let dir = std::env::temp_dir().join(format!("sketrix-test-atomic-{}", now_ms()));
        let path = dir.join("nested").join("file.txt");
        atomic_write(&path, b"one").unwrap();
        atomic_write(&path, b"two").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "two");
        let _ = fs::remove_dir_all(dir);
    }
}
