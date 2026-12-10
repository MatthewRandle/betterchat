use serde::Serialize;
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{AppHandle, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::{Mutex as AsyncMutex, Notify};

const MAX_PACKAGE: usize = 256 * 1024 * 1024;
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    pub current_version: String,
    pub available_version: Option<String>,
    pub state: String,
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub release_notes: String,
    pub message: String,
    pub error: Option<String>,
}

#[cfg(test)]
mod tests {
    #[test]
    #[ignore = "Requires BETTERCHAT_VERIFY_ARTIFACT pointing to the signed release installer"]
    fn release_artifact_matches_trusted_publisher() {
        use base64::Engine;
        use minisign_verify::{PublicKey, Signature};
        let artifact =
            std::env::var("BETTERCHAT_VERIFY_ARTIFACT").expect("Set the release artifact path");
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let decode = |value: &str| {
            String::from_utf8(
                base64::engine::general_purpose::STANDARD
                    .decode(value.trim())
                    .unwrap(),
            )
            .unwrap()
        };
        let public = PublicKey::decode(&decode(
            config["plugins"]["updater"]["pubkey"].as_str().unwrap(),
        ))
        .unwrap();
        let signature = Signature::decode(&decode(
            &std::fs::read_to_string(format!("{artifact}.sig")).unwrap(),
        ))
        .unwrap();
        let bytes = std::fs::read(artifact).unwrap();
        public
            .verify(&bytes, &signature, false)
            .expect("The installer is not signed by the publisher trusted by this app");
        let signed_version = signature
            .trusted_comment()
            .split('\t')
            .find_map(|field| field.strip_prefix("version:"));
        assert_eq!(
            signed_version,
            Some(env!("CARGO_PKG_VERSION")),
            "The signature must bind the exact app version"
        );
    }
}
struct Prepared {
    update: Update,
    bytes: Vec<u8>,
}
pub struct Updates {
    status: Mutex<UpdateStatus>,
    prepared: AsyncMutex<Option<Prepared>>,
    cache: PathBuf,
}
impl Updates {
    pub fn new(version: String, cache: PathBuf) -> Arc<Self> {
        Arc::new(Self { status: Mutex::new(UpdateStatus { current_version: version, available_version: None, state: "idle".into(), downloaded_bytes: 0, total_bytes: None, release_notes: String::new(), message: "Updates are checked automatically. Downloads install only when you choose to restart.".into(), error: None }), prepared: AsyncMutex::new(None), cache })
    }
    pub fn status(&self) -> UpdateStatus {
        self.status.lock().unwrap().clone()
    }
    fn failed(&self, message: &str) {
        let mut status = self.status.lock().unwrap();
        status.state = "error".into();
        status.message = message.into();
        status.error = Some(message.into());
    }
    pub fn check(self: &Arc<Self>, app: AppHandle) -> UpdateStatus {
        {
            let mut status = self.status.lock().unwrap();
            if ["checking", "downloading", "ready", "installing"].contains(&status.state.as_str()) {
                return status.clone();
            }
            status.state = "checking".into();
            status.message = "Checking for updates…".into();
            status.error = None;
            status.available_version = None;
            status.release_notes.clear();
            status.downloaded_bytes = 0;
            status.total_bytes = None;
        }
        let updates = self.clone();
        tauri::async_runtime::spawn(async move {
            if let Err(message) = updates.download(app).await {
                updates.failed(&message);
            }
        });
        self.status()
    }
    async fn download(self: &Arc<Self>, app: AppHandle) -> Result<(), String> {
        let exit_app = app.clone();
        let mut builder = app
            .updater_builder()
            .timeout(Duration::from_secs(180))
            .on_before_exit(move || {
                if let Some(mcp) = exit_app.try_state::<crate::mcp::McpRuntime>() {
                    mcp.stop();
                }
            });
        // Test endpoints and publishers are never accepted by production builds.
        #[cfg(debug_assertions)]
        {
            if let Ok(endpoint) = std::env::var("BETTERCHAT_TEST_UPDATE_ENDPOINT") {
                let url =
                    tauri::Url::parse(&endpoint).map_err(|_| "Invalid test update endpoint.")?;
                if url.scheme() != "http" || url.host_str() != Some("127.0.0.1") {
                    return Err("Test updates must use loopback HTTP.".into());
                }
                builder = builder
                    .endpoints(vec![url])
                    .map_err(|_| "Invalid test update endpoint.")?
                    .no_proxy();
                if let Ok(key) = std::env::var("BETTERCHAT_TEST_UPDATE_PUBLIC_KEY") {
                    builder = builder.pubkey(key);
                }
            }
        }
        let updater = builder
            .build()
            .map_err(|_| "Could not initialize the update service.")?;
        let update = match tokio::time::timeout(Duration::from_secs(25), updater.check()).await {
            Ok(Ok(Some(update))) => update,
            Ok(Ok(None)) => { let mut status = self.status.lock().unwrap(); status.state = "current".into(); status.message = "You’re on the latest version.".into(); return Ok(()); }
            _ => return Err("Could not check for updates. The first release may not be published yet, or your connection may be unavailable. Try again later.".into()),
        };
        let secure = update.download_url.scheme() == "https";
        let local_test = cfg!(debug_assertions)
            && update.download_url.scheme() == "http"
            && update.download_url.host_str() == Some("127.0.0.1");
        if !secure && !local_test {
            return Err("The update download was rejected because it does not use HTTPS.".into());
        }
        {
            let mut status = self.status.lock().unwrap();
            status.state = "downloading".into();
            status.available_version = Some(update.version.clone());
            status.release_notes = update
                .body
                .clone()
                .unwrap_or_default()
                .chars()
                .take(12000)
                .collect();
            status.message = "Downloading the update in the background…".into();
        }
        let cache_file = self.cache.join("update.bin");
        let cached = std::fs::metadata(&cache_file)
            .ok()
            .filter(|metadata| metadata.len() <= MAX_PACKAGE as u64)
            .and_then(|_| std::fs::read(&cache_file).ok())
            .filter(|bytes| update.verify(bytes).is_ok());
        let bytes = if let Some(bytes) = cached {
            bytes
        } else {
            let too_large = Arc::new(Notify::new());
            let notify = too_large.clone();
            let progress = self.clone();
            let result = update.download(
                move |chunk, total| {
                    let mut status = progress.status.lock().unwrap();
                    status.downloaded_bytes = status.downloaded_bytes.saturating_add(chunk as u64);
                    status.total_bytes = total;
                    if status.downloaded_bytes > MAX_PACKAGE as u64
                        || total.is_some_and(|total| total > MAX_PACKAGE as u64)
                    {
                        notify.notify_one();
                    }
                },
                || {},
            );
            tokio::select! {
                result = result => result.map_err(|_| "The update could not be downloaded or its signature/version could not be verified. Retry the update; it has not been installed.")?,
                _ = too_large.notified() => return Err("The update package exceeds BetterChat’s download limit.".into()),
            }
        };
        // The plugin verifies publisher and signed version before returning bytes.
        // A cached package is reverified against fresh release metadata on every launch.
        if std::fs::create_dir_all(&self.cache).is_ok() {
            let temporary = self
                .cache
                .join(format!("update-{}.tmp", uuid::Uuid::new_v4()));
            if std::fs::write(&temporary, &bytes).is_ok() {
                let _ = std::fs::rename(&temporary, &cache_file);
            }
            let _ = std::fs::remove_file(temporary);
        }
        let length = bytes.len() as u64;
        *self.prepared.lock().await = Some(Prepared { update, bytes });
        let mut status = self.status.lock().unwrap();
        status.state = "ready".into();
        status.downloaded_bytes = length;
        status.total_bytes = Some(length);
        status.message = "Update downloaded and verified. Restart whenever you’re ready.".into();
        Ok(())
    }
    pub async fn install(&self, app: &AppHandle) -> Result<(), String> {
        #[cfg(debug_assertions)]
        if std::env::var_os("BETTERCHAT_TEST_UPDATE_ENDPOINT").is_some() {
            return Err("Installation is disabled for test update feeds.".into());
        }
        let mut prepared = self.prepared.lock().await;
        let update = prepared
            .as_ref()
            .ok_or("No verified update is ready to install.")?;
        {
            let mut status = self.status.lock().unwrap();
            status.state = "installing".into();
            status.message = "Installing the update. BetterChat will reopen shortly…".into();
            status.error = None;
        }
        if update.update.install(&update.bytes).is_err() {
            let mut status = self.status.lock().unwrap();
            status.state = "ready".into();
            status.error = Some("The installer could not start. You can retry when ready.".into());
            return Err("The installer could not start. Please retry.".into());
        }
        prepared.take();
        #[cfg(not(windows))]
        app.restart();
        #[cfg(windows)]
        let _ = app;
        Ok(())
    }
    pub fn start(self: &Arc<Self>, app: AppHandle) {
        if cfg!(debug_assertions) || std::env::var_os("BETTERCHAT_DISABLE_UPDATE_CHECKS").is_some()
        {
            return;
        }
        let updates = self.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_secs(10)).await;
            loop {
                updates.check(app.clone());
                tokio::time::sleep(Duration::from_secs(6 * 60 * 60)).await;
            }
        });
    }
}
