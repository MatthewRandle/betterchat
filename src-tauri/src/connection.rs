use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::sync::watch;

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SavedConnection {
    version: u8,
    enabled: bool,
    tunnel_id: String,
    credential: Vec<u8>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionStatus {
    pub bundled: bool,
    pub version: String,
    pub configured: bool,
    pub tunnel_id: String,
    pub has_saved_key: bool,
    pub enabled: bool,
    pub state: String,
    pub ready: bool,
    pub message: String,
}

pub struct Connection {
    directory: PathBuf,
    executable: PathBuf,
    saved: Mutex<SavedConnection>,
    status: Mutex<ConnectionStatus>,
    changes: watch::Sender<u64>,
}

pub fn validate_id(id: &str) -> bool {
    let Some(tail) = id.strip_prefix("tunnel_") else {
        return false;
    };
    let valid = |part: &str, len: usize| {
        part.len() == len
            && part
                .bytes()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
    };
    valid(tail, 32)
        || tail
            .split_once('_')
            .is_some_and(|(namespace, value)| valid(namespace, 4) && valid(value, 32))
}

struct HealthMarker(PathBuf);
impl Drop for HealthMarker {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

impl Connection {
    pub fn new(
        directory: PathBuf,
        executable: PathBuf,
        legacy: &HashMap<String, String>,
    ) -> Arc<Self> {
        let file = directory.join("connection.json");
        let mut message = "The connection helper is included. Connect your OpenAI account once to enable AI-created tasks.".to_string();
        let saved = match std::fs::read(&file) {
            Ok(bytes) => {
                match serde_json::from_slice::<SavedConnection>(&bytes) {
                    Ok(saved) if saved.version == 1 => saved,
                    _ => {
                        message = "The saved connection could not be read. Enter your tunnel details again.".into();
                        SavedConnection::default()
                    }
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                match (
                    legacy.get("BETTERCHAT_TUNNEL_ID"),
                    legacy.get("CONTROL_PLANE_API_KEY"),
                ) {
                    (Some(id), Some(key)) if validate_id(id) && !key.trim().is_empty() => {
                        match crate::credentials::seal(key) {
                            Ok(credential) => SavedConnection {
                                version: 1,
                                enabled: true,
                                tunnel_id: id.clone(),
                                credential,
                            },
                            Err(_) => SavedConnection::default(),
                        }
                    }
                    _ => SavedConnection::default(),
                }
            }
            Err(_) => {
                message = "BetterChat could not read its connection settings.".into();
                SavedConnection::default()
            }
        };
        let (changes, _) = watch::channel(0);
        let configured = !saved.tunnel_id.is_empty() && !saved.credential.is_empty();
        let connection = Arc::new(Self {
            status: Mutex::new(ConnectionStatus {
                bundled: executable.is_file(),
                version: "0.0.22".into(),
                configured,
                tunnel_id: saved.tunnel_id.clone(),
                has_saved_key: !saved.credential.is_empty(),
                enabled: saved.enabled,
                state: if configured {
                    "starting"
                } else {
                    "not_configured"
                }
                .into(),
                ready: false,
                message,
            }),
            saved: Mutex::new(saved),
            directory,
            executable,
            changes,
        });
        // Migrate a previously configured environment once. App settings take precedence afterward.
        if !file.exists() && configured {
            if connection
                .persist(&connection.saved.lock().unwrap())
                .is_err()
            {
                connection.set_state(
                    "failed",
                    false,
                    "Could not save the migrated connection. Enter the details in Connect ChatGPT.",
                );
            }
        }
        connection
    }

    fn persist(&self, saved: &SavedConnection) -> Result<(), String> {
        std::fs::create_dir_all(&self.directory)
            .map_err(|_| "Could not create connection settings.")?;
        let temporary = self
            .directory
            .join(format!("connection-{}.tmp", uuid::Uuid::new_v4()));
        let result = (|| {
            let bytes =
                serde_json::to_vec(saved).map_err(|_| "Could not encode connection settings.")?;
            std::fs::write(&temporary, bytes).map_err(|_| "Could not save connection settings.")?;
            std::fs::rename(&temporary, self.directory.join("connection.json"))
                .map_err(|_| "Could not replace connection settings.")
        })();
        if result.is_err() {
            let _ = std::fs::remove_file(temporary);
        }
        result.map_err(str::to_string)
    }

    pub fn status(&self) -> ConnectionStatus {
        self.status.lock().unwrap().clone()
    }
    fn set_state(&self, state: &str, ready: bool, message: &str) {
        let mut status = self.status.lock().unwrap();
        status.state = state.into();
        status.ready = ready;
        status.message = message.into();
    }
    fn changed(&self, saved: &SavedConnection) {
        let mut status = self.status.lock().unwrap();
        status.configured = !saved.tunnel_id.is_empty() && !saved.credential.is_empty();
        status.tunnel_id = saved.tunnel_id.clone();
        status.has_saved_key = !saved.credential.is_empty();
        status.enabled = saved.enabled;
        status.ready = false;
        status.state = if saved.enabled {
            "starting"
        } else {
            "disconnected"
        }
        .into();
        status.message = if saved.enabled {
            "Starting your saved connection…"
        } else {
            "Disconnected. Your local tasks are still available."
        }
        .into();
        self.changes
            .send_modify(|generation| *generation = generation.wrapping_add(1));
    }
    pub fn save(&self, id: String, key: String) -> Result<ConnectionStatus, String> {
        let id = id.trim().to_string();
        let key = key.trim();
        if !validate_id(&id) {
            return Err("Paste the complete tunnel ID from OpenAI Tunnels settings.".into());
        }
        if !key.is_empty()
            && (key.len() < 20 || key.len() > 1024 || key.chars().any(char::is_control))
        {
            return Err("Enter a valid runtime API key.".into());
        }
        if key.starts_with("sk-admin-") {
            return Err("Use a runtime API key, not an admin key.".into());
        }
        let mut current = self.saved.lock().unwrap();
        let credential = if key.is_empty() {
            if current.credential.is_empty() {
                return Err("Enter your runtime API key to connect.".into());
            }
            current.credential.clone()
        } else {
            crate::credentials::seal(key)?
        };
        let saved = SavedConnection {
            version: 1,
            enabled: true,
            tunnel_id: id,
            credential,
        };
        self.persist(&saved)?;
        *current = saved;
        self.changed(&current);
        drop(current);
        Ok(self.status())
    }
    pub fn action(&self, action: &str) -> Result<ConnectionStatus, String> {
        let mut current = self.saved.lock().unwrap();
        let mut saved = current.clone();
        match action {
            "reconnect" => {
                if saved.credential.is_empty() {
                    return Err("Enter your tunnel details to connect first.".into());
                }
                saved.enabled = true;
            }
            "disconnect" => saved.enabled = false,
            "forget" => {
                saved = SavedConnection {
                    version: 1,
                    ..Default::default()
                }
            }
            _ => return Err("Unknown connection action.".into()),
        }
        self.persist(&saved)?;
        *current = saved;
        self.changed(&current);
        drop(current);
        Ok(self.status())
    }

    pub async fn supervise(&self, endpoint: String, local_key: String) {
        let client = match reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(2))
            .build()
        {
            Ok(client) => client,
            Err(_) => {
                self.set_state("failed", false, "Could not initialize connection checks.");
                return;
            }
        };
        let mut changes = self.changes.subscribe();
        loop {
            changes.borrow_and_update();
            let saved = self.saved.lock().unwrap().clone();
            let mut child = None;
            let mut child_job = None;
            let health_file = self
                .directory
                .join(format!("tunnel-health-{}.url", uuid::Uuid::new_v4()));
            let _health_marker = HealthMarker(health_file.clone());
            if saved.enabled && !saved.credential.is_empty() {
                match crate::credentials::unseal(&saved.credential) {
                    Err(message) => self.set_state("failed", false, &message),
                    Ok(key) if !self.executable.is_file() => {
                        let _ = key;
                        self.set_state("client_missing", false, "The bundled connection helper is missing. Reinstall BetterChat to repair it.");
                    }
                    Ok(key) => {
                        let mut command = tokio::process::Command::new(&self.executable);
                        command
                            .arg("run")
                            .env("CONTROL_PLANE_TUNNEL_ID", &saved.tunnel_id)
                            .env("CONTROL_PLANE_API_KEY", key)
                            .env("MCP_SERVER_URL", &endpoint)
                            .env(
                                "MCP_EXTRA_HEADERS",
                                "X-BetterChat-Key: env:BETTERCHAT_LOCAL_MCP_KEY",
                            )
                            .env("BETTERCHAT_LOCAL_MCP_KEY", &local_key)
                            .env("MCP_OAUTH_DISCOVERY", "disabled")
                            .env("MCP_STARTUP_WAIT_TIMEOUT", "10s")
                            .env("CONTROL_PLANE_INITIAL_POLL_TIMEOUT", "1s")
                            .env("HEALTH_LISTEN_ADDR", "127.0.0.1:0")
                            .env("HEALTH_URL_FILE", &health_file)
                            .env_remove("TURSO_AUTH_TOKEN")
                            .env_remove("TURSO_DATABASE_URL")
                            .env_remove("OPENAI_ADMIN_KEY")
                            .env_remove("OPENAI_API_KEY")
                            .stdin(std::process::Stdio::null())
                            .stdout(std::process::Stdio::null())
                            .stderr(std::process::Stdio::null())
                            .kill_on_drop(true);
                        #[cfg(windows)]
                        command.creation_flags(0x08000000);
                        match command.spawn() {
                            Ok(mut process) => {
                                match crate::child_job::ChildJob::attach(process.id().unwrap_or_default()) {
                                    Ok(job) => { child_job = Some(job); child = Some(process); self.set_state("connecting", false, "Connecting to OpenAI… BetterChat will reconnect automatically while it is open."); }
                                    Err(message) => { let _ = process.kill().await; self.set_state("failed", false, &message); }
                                }
                            }
                            Err(_) => self.set_state("failed", false, "Could not start the bundled connection helper. Reinstall BetterChat or retry."),
                        }
                    }
                }
            } else if !saved.tunnel_id.is_empty() {
                self.set_state(
                    "disconnected",
                    false,
                    "Disconnected. Your local tasks are still available.",
                );
            }
            let started = std::time::Instant::now();
            loop {
                tokio::select! {
                    result = changes.changed() => { if result.is_err() { return; } break; }
                    _ = tokio::time::sleep(Duration::from_secs(2)) => {
                        if let Some(process) = child.as_mut() {
                            if !matches!(process.try_wait(), Ok(None)) {
                                child = None; self.set_state("failed", false, "The connection helper stopped. Check your tunnel ID and runtime key, then retry.");
                            } else {
                                match health(&health_file, &client).await {
                                    Health::Ready => self.set_state("ready", true, "Tunnel ready. Connect it in ChatGPT, then enable BetterChat in your conversation."),
                                    Health::Rejected => self.set_state("failed", false, "OpenAI rejected the connection. Check the runtime key and its Read and Use access to this tunnel."),
                                    Health::Waiting if started.elapsed() > Duration::from_secs(25) => self.set_state("connecting", false, "Still waiting for OpenAI. Check your internet connection and that the runtime key has Read and Use access to this tunnel."),
                                    Health::Waiting => self.set_state("connecting", false, "Connecting to OpenAI…"),
                                }
                            }
                        }
                    }
                }
            }
            if let Some(mut process) = child {
                let _ = process.kill().await;
                let _ = process.wait().await;
            }
            let _ = std::fs::remove_file(health_file);
            drop(child_job);
        }
    }
}

enum Health {
    Ready,
    Rejected,
    Waiting,
}
async fn health(file: &Path, client: &reqwest::Client) -> Health {
    let Ok(value) = std::fs::read_to_string(file) else {
        return Health::Waiting;
    };
    let Ok(mut url) = tauri::Url::parse(value.trim()) else {
        return Health::Waiting;
    };
    if url.scheme() != "http" || url.host_str() != Some("127.0.0.1") || url.port().is_none() {
        return Health::Waiting;
    }
    url.set_path("/health");
    url.set_query(Some("details=true"));
    let Ok(mut response) = client.get(url).send().await else {
        return Health::Waiting;
    };
    if !response.status().is_success() {
        return Health::Waiting;
    }
    let mut bytes = Vec::new();
    loop {
        match response.chunk().await {
            Ok(Some(chunk)) if bytes.len() + chunk.len() <= 65536 => {
                bytes.extend_from_slice(&chunk)
            }
            Ok(None) => break,
            _ => return Health::Waiting,
        }
    }
    let Ok(value) = serde_json::from_slice::<serde_json::Value>(&bytes) else {
        return Health::Waiting;
    };
    let control = &value["components"]["control-plane"];
    if matches!(control["details"]["http_status"].as_u64(), Some(401 | 403)) {
        return Health::Rejected;
    }
    if value["ready"] == true
        && control["status"] == "ok"
        && !control["details"]["last_success"].is_null()
        && control["state"] != "stopped"
    {
        Health::Ready
    } else {
        Health::Waiting
    }
}

pub fn open_account_page(page: &str) -> Result<(), String> {
    let url = match page {
        "tunnels" => "https://platform.openai.com/settings/organization/tunnels",
        "keys" => "https://platform.openai.com/settings/organization/api-keys",
        _ => return Err("Unknown account page.".into()),
    };
    #[cfg(windows)]
    let mut command = {
        let mut command = std::process::Command::new("rundll32.exe");
        command.args(["url.dll,FileProtocolHandler", url]);
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
        command
    };
    #[cfg(target_os = "macos")]
    let mut command = {
        let mut command = std::process::Command::new("open");
        command.arg(url);
        command
    };
    #[cfg(all(not(windows), not(target_os = "macos")))]
    let mut command = {
        let mut command = std::process::Command::new("xdg-open");
        command.arg(url);
        command
    };
    command
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|_| {
            "Could not open your browser. Open OpenAI Platform settings to continue.".into()
        })
}

#[cfg(test)]
mod tests {
    #[test]
    fn validates_complete_official_tunnel_ids() {
        assert!(super::validate_id(
            "tunnel_0123456789abcdef0123456789abcdef"
        ));
        assert!(super::validate_id(
            "tunnel_abcd_0123456789abcdef0123456789abcdef"
        ));
        for value in [
            "tunnel_",
            "tunnel_ABCDEF0123456789abcdef0123456789",
            "https://example.com",
            "tunnel_../secrets",
        ] {
            assert!(!super::validate_id(value));
        }
    }
}
