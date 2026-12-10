use libsql::{params, Builder, Connection, Database};
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, path::PathBuf, time::Duration};
use tokio::sync::Mutex;

pub struct Store {
    pub config_paths: Vec<PathBuf>,
    connection: Mutex<Option<Repository>>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SavedDatabase {
    url: String,
    credential: Vec<u8>,
}

#[cfg(all(test, windows))]
mod database_settings_tests {
    use super::*;

    #[test]
    fn database_credentials_persist_encrypted_and_can_keep_the_saved_token() {
        tauri::async_runtime::block_on(async {
            let directory =
                std::env::temp_dir().join(format!("betterchat-settings-{}", uuid::Uuid::new_v4()));
            let paths = vec![directory.join("database.env")];
            let store = Store::new(paths.clone());
            let token = "synthetic-turso-token-for-settings-test";
            assert!(store
                .save_database("http://example.com", token)
                .await
                .is_err());
            assert!(store
                .save_database("libsql://example.turso.io?token=secret", token)
                .await
                .is_err());
            let status = store
                .save_database("libsql://example.turso.io", token)
                .await
                .unwrap();
            assert_eq!(status["hasSavedToken"], true);
            assert!(!status.to_string().contains(token));
            let bytes = std::fs::read(directory.join("database.json")).unwrap();
            assert!(!bytes
                .windows(token.len())
                .any(|part| part == token.as_bytes()));
            let reopened = Store::new(paths);
            assert_eq!(reopened.settings().unwrap()["TURSO_AUTH_TOKEN"], token);
            reopened
                .save_database("libsql://replacement.turso.io", "")
                .await
                .unwrap();
            let settings = reopened.settings().unwrap();
            assert_eq!(
                settings["TURSO_DATABASE_URL"],
                "libsql://replacement.turso.io"
            );
            assert_eq!(settings["TURSO_AUTH_TOKEN"], token);
            std::fs::remove_file(directory.join("database.json")).unwrap();
            std::fs::remove_dir(directory).unwrap();
        });
    }
}

#[cfg(test)]
mod live_tests {
    use super::*;

    #[test]
    #[ignore = "Requires a configured Turso database; creates and removes a temporary project"]
    fn turso_round_trip() {
        tauri::async_runtime::block_on(async {
            let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .parent()
                .unwrap()
                .to_path_buf();
            let store = Store::new(vec![root.join(".env")]);
            let marker = format!(
                "BetterChat connection check {}",
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            );
            let _initial = store
                .load(None)
                .await
                .expect("Turso connection and schema migration failed");
            let created = store
                .load(Some(Change::CreateProject {
                    name: marker.clone(),
                }))
                .await
                .expect("Turso project creation failed");
            let project_id = created
                .projects
                .iter()
                .find(|p| p.name == marker)
                .expect("Created project was not returned")
                .id;
            let result: Result<(), String> = async {
                let data = store
                    .load(Some(Change::CreateFolder {
                        project_id,
                        parent_id: None,
                        name: "Parent".into(),
                    }))
                    .await?;
                let parent = data
                    .folders
                    .iter()
                    .find(|f| f.project_id == project_id && f.name == "Parent")
                    .ok_or("Parent folder was not stored")?
                    .id;
                let data = store
                    .load(Some(Change::CreateFolder {
                        project_id,
                        parent_id: Some(parent),
                        name: "Child".into(),
                    }))
                    .await?;
                let child = data
                    .folders
                    .iter()
                    .find(|f| f.project_id == project_id && f.parent_id == Some(parent))
                    .ok_or("Nested folder was not stored")?
                    .id;
                if store
                    .load(Some(Change::MoveFolder {
                        id: parent,
                        parent_id: Some(child),
                    }))
                    .await
                    .is_ok()
                {
                    return Err("Database allowed a cyclic folder move".into());
                }
                let data = store
                    .load(Some(Change::RenameFolder {
                        id: child,
                        name: "Renamed child".into(),
                    }))
                    .await?;
                if !data
                    .folders
                    .iter()
                    .any(|f| f.id == child && f.name == "Renamed child")
                {
                    return Err("Folder rename was not persisted".into());
                }
                let data = store
                    .load(Some(Change::MoveFolder {
                        id: child,
                        parent_id: None,
                    }))
                    .await?;
                if !data
                    .folders
                    .iter()
                    .any(|f| f.id == child && f.parent_id.is_none())
                {
                    return Err("Folder move was not persisted".into());
                }
                // A new backend instance verifies that data is coming from Turso.
                let reopened = Store::new(store.config_paths.clone()).load(None).await?;
                if !reopened.folders.iter().any(|f| f.id == child) {
                    return Err("Folder did not survive reconnecting".into());
                }
                let url = format!("https://chatgpt.com/c/betterchat-verification-{project_id}");
                let assigned = store
                    .load(Some(Change::MoveChat {
                        url: url.clone(),
                        title: "Verification chat".into(),
                        project_id,
                        folder_id: Some(child),
                    }))
                    .await?;
                let chat_id = format!("betterchat-verification-{project_id}");
                if !assigned
                    .chats
                    .iter()
                    .any(|c| c.id == chat_id && c.folder_id == Some(child))
                {
                    return Err("Chat placement was not saved".into());
                }
                let reassigned = store
                    .load(Some(Change::MoveChat {
                        url,
                        title: "Verification chat".into(),
                        project_id,
                        folder_id: None,
                    }))
                    .await?;
                if reassigned.chats.iter().filter(|c| c.id == chat_id).count() != 1
                    || !reassigned
                        .chats
                        .iter()
                        .any(|c| c.id == chat_id && c.folder_id.is_none())
                {
                    return Err(
                        "Chat reassignment created a duplicate or lost its destination".into(),
                    );
                }
                let reopened = Store::new(store.config_paths.clone()).load(None).await?;
                if !reopened.chats.iter().any(|c| c.id == chat_id) {
                    return Err("Chat placement did not survive reconnecting".into());
                }
                Ok(())
            }
            .await;
            // Delete only the exact temporary project created by this test.
            let cleaned = store
                .load(Some(Change::DeleteProject { id: project_id }))
                .await
                .expect("Temporary test project cleanup failed");
            assert!(!cleaned.folders.iter().any(|f| f.project_id == project_id));
            assert!(!cleaned.projects.iter().any(|p| p.id == project_id));
            assert!(!cleaned.chats.iter().any(|c| c.project_id == project_id));
            result.expect("Live Turso folder verification failed");
        });
    }
}

struct Repository {
    _database: Database,
    connection: Connection,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    id: i64,
    name: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    id: i64,
    pub project_id: i64,
    parent_id: Option<i64>,
    name: String,
}

#[derive(Serialize)]
pub struct Workspace {
    pub projects: Vec<Project>,
    pub folders: Vec<Folder>,
    pub chats: Vec<Chat>,
    pub tasks: Vec<crate::tasks::TaskSummary>,
    #[serde(rename = "activeProjectId")]
    pub active_project_id: Option<i64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Chat {
    pub id: String,
    pub url: String,
    pub title: String,
    project_id: i64,
    folder_id: Option<i64>,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum Change {
    MoveChat {
        url: String,
        title: String,
        project_id: i64,
        folder_id: Option<i64>,
    },
    CreateProject {
        name: String,
    },
    RenameProject {
        id: i64,
        name: String,
    },
    DeleteProject {
        id: i64,
    },
    CreateFolder {
        project_id: i64,
        parent_id: Option<i64>,
        name: String,
    },
    RenameFolder {
        id: i64,
        name: String,
    },
    MoveFolder {
        id: i64,
        parent_id: Option<i64>,
    },
    DeleteFolder {
        id: i64,
    },
}

fn database_error(error: libsql::Error) -> String {
    // Never return transport details: URLs/headers may contain credentials.
    let message = error.to_string();
    for safe in [
        "Parent folder must belong to the same project",
        "A folder cannot be moved inside itself or its descendants",
        "Folders cannot move between projects",
        "Project does not exist",
        "Chat folder must belong to the selected project",
    ] {
        if message.contains(safe) {
            return safe.into();
        }
    }
    if message.contains("UNIQUE constraint") {
        return "That name already exists here. Choose another name.".into();
    }
    "Turso request failed. Check your connection, database URL, and read/write token, then retry."
        .into()
}

fn name(value: String) -> Result<String, String> {
    let value = value.trim();
    if value.is_empty() || value.chars().count() > 120 || value.chars().any(char::is_control) {
        return Err("Use a name between 1 and 120 characters, without control characters.".into());
    }
    Ok(value.to_string())
}

impl Store {
    pub fn new(config_paths: Vec<PathBuf>) -> Self {
        Self {
            config_paths,
            connection: Mutex::new(None),
        }
    }

    pub fn settings(&self) -> Result<HashMap<String, String>, String> {
        let mut settings = HashMap::new();
        for path in &self.config_paths {
            if !path.exists() {
                continue;
            }
            let entries = dotenvy::from_path_iter(path)
                .map_err(|_| "Could not read database configuration.".to_string())?;
            for entry in entries {
                let (key, value) =
                    entry.map_err(|_| "Invalid database configuration file.".to_string())?;
                settings.insert(key, value);
            }
        }
        for (key, value) in std::env::vars() {
            if key.starts_with("TURSO_")
                || key.starts_with("BETTERCHAT_")
                || key.starts_with("CONTROL_PLANE_")
            {
                settings.insert(key, value);
            }
        }
        if let Some(path) = self.database_settings_path() {
            match std::fs::read(path) {
                Ok(bytes) => {
                    let saved: SavedDatabase = serde_json::from_slice(&bytes)
                        .map_err(|_| "Could not read saved Turso settings.")?;
                    settings.insert("TURSO_DATABASE_URL".into(), saved.url);
                    settings.insert(
                        "TURSO_AUTH_TOKEN".into(),
                        crate::credentials::unseal(&saved.credential)?,
                    );
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(_) => return Err("Could not read saved Turso settings.".into()),
            }
        }
        Ok(settings)
    }

    fn database_settings_path(&self) -> Option<PathBuf> {
        self.config_paths
            .first()?
            .parent()
            .map(|path| path.join("database.json"))
    }

    pub fn database_status(&self) -> Result<serde_json::Value, String> {
        let settings = self.settings()?;
        Ok(serde_json::json!({
            "url": settings.get("TURSO_DATABASE_URL").cloned().unwrap_or_default(),
            "hasSavedToken": settings.get("TURSO_AUTH_TOKEN").is_some_and(|token| !token.trim().is_empty())
        }))
    }

    pub async fn save_database(&self, url: &str, token: &str) -> Result<serde_json::Value, String> {
        let url = url.trim();
        let parsed = tauri::Url::parse(url).map_err(|_| "Enter a valid Turso database URL.")?;
        if !matches!(parsed.scheme(), "libsql" | "https")
            || parsed.host_str().is_none()
            || !parsed.username().is_empty()
            || parsed.password().is_some()
            || parsed.query().is_some()
            || parsed.fragment().is_some()
        {
            return Err(
                "Use a libsql:// or https:// Turso database URL without embedded credentials."
                    .into(),
            );
        }
        let mut connection = self.connection.lock().await;
        let token = if token.trim().is_empty() {
            self.settings()?
                .remove("TURSO_AUTH_TOKEN")
                .unwrap_or_default()
        } else {
            token.trim().to_string()
        };
        if token.is_empty() || token.len() > 16384 || token.chars().any(char::is_control) {
            return Err("Enter a valid Turso read/write auth token.".into());
        }
        let saved = SavedDatabase {
            url: url.into(),
            credential: crate::credentials::seal(&token)?,
        };
        let path = self
            .database_settings_path()
            .ok_or("Database settings location is missing.")?;
        std::fs::create_dir_all(path.parent().unwrap())
            .map_err(|_| "Could not create Turso settings.")?;
        let temporary = path.with_file_name(format!("database-{}.tmp", uuid::Uuid::new_v4()));
        let bytes = serde_json::to_vec(&saved).map_err(|_| "Could not encode Turso settings.")?;
        let result =
            std::fs::write(&temporary, bytes).and_then(|_| std::fs::rename(&temporary, &path));
        if result.is_err() {
            let _ = std::fs::remove_file(temporary);
            return Err("Could not save Turso settings.".into());
        }
        *connection = None;
        self.database_status()
    }

    async fn connect(&self) -> Result<Repository, String> {
        let settings = self.settings()?;
        let setting = |key: &str| settings.get(key).cloned().filter(|s| !s.trim().is_empty());
        let missing =
            "Connect Turso: open Setup and enter your database URL and read/write auth token.";
        let url = setting("TURSO_DATABASE_URL").ok_or(missing)?;
        let token = setting("TURSO_AUTH_TOKEN").ok_or(missing)?;
        let parsed = tauri::Url::parse(&url).map_err(|_| "Invalid TURSO_DATABASE_URL.")?;
        if !matches!(parsed.scheme(), "libsql" | "https")
            || parsed.host_str().is_none()
            || !parsed.username().is_empty()
            || parsed.password().is_some()
        {
            return Err(
                "Use a libsql:// or https:// Turso database URL without embedded credentials."
                    .into(),
            );
        }
        let database = Builder::new_remote(url, token)
            .build()
            .await
            .map_err(database_error)?;
        let connection = database.connect().map_err(database_error)?;
        connection
            .execute("PRAGMA foreign_keys = ON", ())
            .await
            .map_err(database_error)?;
        connection
            .execute_transactional_batch(include_str!("../migrations/001_projects.sql"))
            .await
            .map_err(database_error)?;
        connection
            .execute_transactional_batch(include_str!("../migrations/002_chats.sql"))
            .await
            .map_err(database_error)?;
        connection
            .execute_transactional_batch(include_str!("../migrations/003_tasks.sql"))
            .await
            .map_err(database_error)?;
        Ok(Repository {
            _database: database,
            connection,
        })
    }

    pub async fn load(&self, change: Option<Change>) -> Result<Workspace, String> {
        let result = tokio::time::timeout(Duration::from_secs(25), self.request(change)).await
            .map_err(|_| "Turso took too long to respond. Refresh to check whether your last change was saved.".to_string())
            .and_then(|result| result);
        // A cancelled request can leave an HTTP stream/transaction open. Reconnect
        // after any failure and re-read credentials on the next explicit retry.
        if result.is_err() {
            *self.connection.lock().await = None;
        }
        result
    }

    pub async fn task_action(
        &self,
        action: crate::tasks::TaskAction,
    ) -> Result<serde_json::Value, String> {
        let mut guard = self.connection.lock().await;
        let result = tokio::time::timeout(Duration::from_secs(30), async {
            if guard.is_none() {
                *guard = Some(self.connect().await?);
            }
            crate::tasks::execute(&guard.as_ref().unwrap().connection, action).await
        })
        .await
        .map_err(|_| {
            "Task request timed out. Refresh before retrying; the write may have completed."
                .to_string()
        })
        .and_then(|r| r);
        if result.is_err() {
            *guard = None;
        }
        result
    }

    async fn request(&self, change: Option<Change>) -> Result<Workspace, String> {
        let mut guard = self.connection.lock().await;
        if guard.is_none() {
            *guard = Some(self.connect().await?);
        }
        let conn = &guard.as_ref().unwrap().connection;
        if let Some(change) = change {
            let changed = match change {
                Change::MoveChat { url, title, project_id, folder_id } => {
                    let chat = crate::chat::reference(&url, &title)?;
                    conn.execute("INSERT INTO betterchat_chats(id, url, title, project_id, folder_id) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET url=excluded.url, title=excluded.title, project_id=excluded.project_id, folder_id=excluded.folder_id, updated_at=strftime('%Y-%m-%dT%H:%M:%fZ', 'now')", params![chat.id, chat.url, chat.title, project_id, folder_id]).await
                },
                Change::CreateProject { name: value } => conn.execute("INSERT INTO betterchat_projects(name) VALUES (?)", [name(value)?]).await,
                Change::RenameProject { id, name: value } => conn.execute("UPDATE betterchat_projects SET name = ? WHERE id = ?", params![name(value)?, id]).await,
                Change::DeleteProject { id } => conn.execute("DELETE FROM betterchat_projects WHERE id = ?", [id]).await,
                Change::CreateFolder { project_id, parent_id, name: value } => conn.execute("INSERT INTO betterchat_folders(project_id, parent_id, name) VALUES (?, ?, ?)", params![project_id, parent_id, name(value)?]).await,
                Change::RenameFolder { id, name: value } => conn.execute("UPDATE betterchat_folders SET name = ? WHERE id = ?", params![name(value)?, id]).await,
                Change::MoveFolder { id, parent_id } => conn.execute("UPDATE betterchat_folders SET parent_id = ? WHERE id = ?", params![parent_id, id]).await,
                Change::DeleteFolder { id } => conn.execute("DELETE FROM betterchat_folders WHERE id = ?", [id]).await,
            }.map_err(database_error)?;
            if changed == 0 {
                return Err("This item no longer exists. Refresh your projects.".into());
            }
        }
        let tx = conn.transaction().await.map_err(database_error)?;
        let mut projects = Vec::new();
        let mut rows = tx
            .query(
                "SELECT id, name FROM betterchat_projects ORDER BY name COLLATE NOCASE, id",
                (),
            )
            .await
            .map_err(database_error)?;
        while let Some(row) = rows.next().await.map_err(database_error)? {
            projects.push(Project {
                id: row.get(0).map_err(database_error)?,
                name: row.get(1).map_err(database_error)?,
            });
        }
        let mut folders = Vec::new();
        let mut rows = tx.query("SELECT id, project_id, parent_id, name FROM betterchat_folders ORDER BY name COLLATE NOCASE, id", ()).await.map_err(database_error)?;
        while let Some(row) = rows.next().await.map_err(database_error)? {
            let parent_id = match row.get_value(2).map_err(database_error)? {
                libsql::Value::Null => None,
                libsql::Value::Integer(value) => Some(value),
                _ => return Err("Invalid folder parent in database.".into()),
            };
            folders.push(Folder {
                id: row.get(0).map_err(database_error)?,
                project_id: row.get(1).map_err(database_error)?,
                parent_id,
                name: row.get(3).map_err(database_error)?,
            });
        }
        let mut chats = Vec::new();
        let mut rows = tx.query("SELECT id, url, title, project_id, folder_id FROM betterchat_chats ORDER BY updated_at DESC, id", ()).await.map_err(database_error)?;
        while let Some(row) = rows.next().await.map_err(database_error)? {
            let folder_id = match row.get_value(4).map_err(database_error)? {
                libsql::Value::Null => None,
                libsql::Value::Integer(id) => Some(id),
                _ => return Err("Invalid chat folder in database.".into()),
            };
            chats.push(Chat {
                id: row.get(0).map_err(database_error)?,
                url: row.get(1).map_err(database_error)?,
                title: row.get(2).map_err(database_error)?,
                project_id: row.get(3).map_err(database_error)?,
                folder_id,
            });
        }
        tx.commit().await.map_err(database_error)?;
        let tasks = crate::tasks::summaries(conn).await?;
        let mut rows = conn
            .query(
                "SELECT active_project_id FROM betterchat_workspace_state WHERE id=1",
                (),
            )
            .await
            .map_err(database_error)?;
        let active_project_id = match rows.next().await.map_err(database_error)? {
            Some(row) => match row.get_value(0).map_err(database_error)? {
                libsql::Value::Integer(id) => Some(id),
                _ => None,
            },
            None => None,
        };
        Ok(Workspace {
            projects,
            folders,
            chats,
            tasks,
            active_project_id,
        })
    }
}
