#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod store;

use store::{Change, Store, Workspace};
use tauri::{LogicalPosition, LogicalSize, Manager, Webview, WebviewBuilder, WebviewUrl};

const SIDEBAR: f64 = 280.0;

fn workspace_origin(url: &tauri::Url, dev_url: Option<&tauri::Url>) -> bool {
    let packaged = (url.scheme() == "tauri" && url.host_str() == Some("localhost"))
        || (matches!(url.scheme(), "http" | "https") && url.host_str() == Some("tauri.localhost"));
    let development = matches!(url.scheme(), "http" | "https")
        && matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"))
        && dev_url.is_some_and(|expected| expected.origin() == url.origin());
    packaged || development
}

fn trusted_workspace(webview: &Webview) -> Result<(), String> {
    let url = webview.url().map_err(|_| "Cannot identify caller.")?;
    let config = webview.app_handle().config();
    let dev_url = if cfg!(debug_assertions) {
        config.build.dev_url.as_ref()
    } else {
        None
    };
    if webview.label() != "main" || !workspace_origin(&url, dev_url) {
        return Err("Only the BetterChat workspace can use this command.".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workspace_origin_accepts_only_packaged_or_configured_local_dev_origin() {
        let dev = tauri::Url::parse("http://127.0.0.1:1430").unwrap();
        for trusted in [
            "http://tauri.localhost/index.html",
            "https://tauri.localhost/index.html",
            "tauri://localhost/index.html",
        ] {
            assert!(workspace_origin(&tauri::Url::parse(trusted).unwrap(), None));
        }
        assert!(workspace_origin(
            &tauri::Url::parse("http://127.0.0.1:1430/index.html").unwrap(),
            Some(&dev)
        ));
        for untrusted in [
            "https://chatgpt.com/",
            "http://127.0.0.1:9999/",
            "http://localhost:1430/",
            "http://tauri.localhost.attacker.test/",
            "tauri://attacker.test/",
        ] {
            assert!(!workspace_origin(
                &tauri::Url::parse(untrusted).unwrap(),
                Some(&dev)
            ));
        }
        assert!(!workspace_origin(&dev, None));
    }
}

#[tauri::command]
async fn load_workspace(
    webview: Webview,
    state: tauri::State<'_, Store>,
) -> Result<Workspace, String> {
    trusted_workspace(&webview)?;
    state.load(None).await
}

#[tauri::command]
async fn change_workspace(
    webview: Webview,
    state: tauri::State<'_, Store>,
    change: Change,
) -> Result<Workspace, String> {
    trusted_workspace(&webview)?;
    state.load(Some(change)).await
}

fn resize_chat(app: &tauri::AppHandle) -> tauri::Result<()> {
    if let (Some(window), Some(chat)) = (app.get_window("main"), app.get_webview("chatgpt")) {
        let size = window
            .inner_size()?
            .to_logical::<f64>(window.scale_factor()?);
        chat.set_bounds(tauri::Rect {
            position: LogicalPosition::new(SIDEBAR, 0.0).into(),
            size: LogicalSize::new((size.width - SIDEBAR).max(1.0), size.height.max(1.0)).into(),
        })?;
    }
    Ok(())
}

#[tauri::command]
async fn show_chat(webview: Webview, app: tauri::AppHandle, visible: bool) -> Result<(), String> {
    trusted_workspace(&webview)?;
    let chat = app
        .get_webview("chatgpt")
        .ok_or("ChatGPT view is not ready.")?;
    if visible {
        resize_chat(&app).map_err(|e| e.to_string())?;
        chat.show().map_err(|e| e.to_string())?;
        chat.set_focus().map_err(|e| e.to_string())?;
    } else {
        chat.hide().map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            load_workspace,
            change_workspace,
            show_chat
        ])
        .setup(|app| {
            let mut paths = Vec::new();
            if let Ok(path) = app.path().app_config_dir() {
                paths.push(path.join("database.env"));
            }
            if cfg!(debug_assertions) {
                if let Ok(cwd) = std::env::current_dir() {
                    paths.push(cwd.join(".env"));
                    if cwd.file_name().is_some_and(|name| name == "src-tauri") {
                        if let Some(parent) = cwd.parent() {
                            paths.push(parent.join(".env"));
                        }
                    }
                }
            }
            app.manage(Store::new(paths));
            let main = app
                .get_webview_window("main")
                .ok_or("Main window is missing")?;
            let mut config = app.config().app.windows[0].clone();
            config.label = "chatgpt".into();
            config.url = WebviewUrl::External("https://chatgpt.com/".parse()?);
            let chat = WebviewBuilder::from_config(&config);
            main.as_ref().window().add_child(
                chat,
                LogicalPosition::new(SIDEBAR, 0.0),
                LogicalSize::new(920.0, 850.0),
            )?;
            resize_chat(app.handle())?;
            let handle = app.handle().clone();
            main.on_window_event(move |event| {
                if matches!(
                    event,
                    tauri::WindowEvent::Resized(_) | tauri::WindowEvent::ScaleFactorChanged { .. }
                ) {
                    if let Err(error) = resize_chat(&handle) {
                        eprintln!("Could not resize ChatGPT: {error}");
                    }
                }
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("BetterChat could not start");
}
