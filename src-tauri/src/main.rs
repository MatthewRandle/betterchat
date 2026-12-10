#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bundled_helper;
mod chat;
mod child_job;
mod connection;
mod credentials;
mod mcp;
mod store;
mod task_windows;
mod tasks;
mod updates;

use std::sync::Arc;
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
    state: tauri::State<'_, Arc<Store>>,
) -> Result<Workspace, String> {
    trusted_workspace(&webview)?;
    state.load(None).await
}

#[tauri::command]
async fn change_workspace(
    webview: Webview,
    state: tauri::State<'_, Arc<Store>>,
    change: Change,
) -> Result<Workspace, String> {
    trusted_workspace(&webview)?;
    state.load(Some(change)).await
}

// This is the website's only capability: request a picker in the trusted local UI.
// It cannot list projects, choose a destination, or write to the database.
#[tauri::command]
async fn request_chat_move(
    webview: Webview,
    app: tauri::AppHandle,
    url: String,
    title: String,
) -> Result<(), String> {
    let origin = webview.url().map_err(|_| "Cannot identify caller.")?;
    if (webview.label() != "chatgpt" && !task_windows::authorized(&webview, &app))
        || origin.origin() != tauri::Url::parse("https://chatgpt.com").unwrap().origin()
    {
        return Err("Only the ChatGPT view can request moving a chat.".into());
    }
    let chat = chat::reference(&url, &title)?;
    let payload =
        serde_json::to_string(&chat).map_err(|_| "Could not prepare the conversation.")?;
    let main = app.get_webview("main").ok_or("Workspace is not ready.")?;
    main.eval(format!(
        "window.dispatchEvent(new CustomEvent('betterchat-move-chat', {{ detail: {payload} }}));"
    ))
    .map_err(|_| "Could not open the project picker.".into())
}

#[tauri::command]
async fn task_command(
    webview: Webview,
    state: tauri::State<'_, Arc<Store>>,
    action: String,
    payload: serde_json::Value,
) -> Result<serde_json::Value, String> {
    trusted_workspace(&webview)?;
    let invalid = |_| "Invalid task arguments.".to_string();
    let action = match action.as_str() {
        "create" => tasks::TaskAction::Create(serde_json::from_value(payload).map_err(invalid)?),
        "get" => tasks::TaskAction::Get(
            payload
                .get("task_id")
                .and_then(|v| v.as_str())
                .ok_or("Task ID is required.")?
                .into(),
        ),
        "preview" => tasks::TaskAction::Preview(
            payload
                .get("task_id")
                .and_then(|v| v.as_str())
                .ok_or("Task ID is required.")?
                .into(),
        ),
        "update" => tasks::TaskAction::Update(serde_json::from_value(payload).map_err(invalid)?),
        "set_project" => tasks::TaskAction::SetProject(
            payload
                .get("project_id")
                .and_then(|v| v.as_i64())
                .ok_or("Project ID is required.")?,
        ),
        _ => return Err("Unsupported task action.".into()),
    };
    state.task_action(action).await
}
#[tauri::command]
async fn start_task_chat(
    webview: Webview,
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<Store>>,
    task_id: String,
    send: bool,
) -> Result<serde_json::Value, String> {
    trusted_workspace(&webview)?;
    task_windows::start(&app, &state, task_id, send).await
}
#[tauri::command]
async fn resume_task_chat(
    webview: Webview,
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<Store>>,
    task_id: String,
    url: String,
) -> Result<(), String> {
    trusted_workspace(&webview)?;
    let task = state.task_action(tasks::TaskAction::Get(task_id)).await?;
    let detail: tasks::TaskDetail =
        serde_json::from_value(task).map_err(|_| "Invalid saved task.")?;
    if !detail
        .chats
        .iter()
        .any(|chat| chat.chat_url.as_deref() == Some(&url))
    {
        return Err("This chat is not linked to the task.".into());
    }
    let url = chat::reference(&url, "Task chat")?.url;
    let chat = app.get_webview("chatgpt").ok_or("ChatGPT is not ready.")?;
    chat.navigate(url.parse().unwrap())
        .map_err(|_| "Could not resume task chat.")?;
    chat.show().map_err(|_| "Could not show task chat.")?;
    chat.set_focus()
        .map_err(|_| "Could not focus task chat.".into())
}
#[tauri::command]
async fn task_handoff(
    webview: Webview,
    app: tauri::AppHandle,
) -> Result<serde_json::Value, String> {
    task_windows::claim(&webview, &app)
}
#[tauri::command]
async fn task_handoff_result(
    webview: Webview,
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<Store>>,
    outcome: String,
) -> Result<serde_json::Value, String> {
    task_windows::report(&webview, &app, &state, outcome).await
}
#[tauri::command]
async fn mcp_status(
    webview: Webview,
    state: tauri::State<'_, mcp::McpRuntime>,
) -> Result<mcp::McpStatus, String> {
    trusted_workspace(&webview)?;
    Ok(state.status())
}

#[tauri::command]
async fn connection_command(
    webview: Webview,
    app: tauri::AppHandle,
    connection: tauri::State<'_, Arc<connection::Connection>>,
    store: tauri::State<'_, Arc<Store>>,
    action: String,
    payload: Option<serde_json::Value>,
) -> Result<serde_json::Value, String> {
    trusted_workspace(&webview)?;
    let payload = payload.unwrap_or_default();
    match action.as_str() {
        "database_status" => return store.database_status(),
        "save_database" => {
            return store
                .save_database(
                    payload
                        .get("url")
                        .and_then(|value| value.as_str())
                        .unwrap_or_default(),
                    payload
                        .get("token")
                        .and_then(|value| value.as_str())
                        .unwrap_or_default(),
                )
                .await
        }
        "status" => {}
        "licenses" => return Ok(serde_json::json!({"text": bundled_helper::notices()})),
        "save" => {
            connection.save(
                payload
                    .get("tunnel_id")
                    .and_then(|value| value.as_str())
                    .ok_or("Tunnel ID is required.")?
                    .into(),
                payload
                    .get("api_key")
                    .and_then(|value| value.as_str())
                    .unwrap_or_default()
                    .into(),
            )?;
        }
        "reconnect" | "disconnect" | "forget" => {
            connection.action(&action)?;
        }
        "open" => {
            let page = payload
                .get("page")
                .and_then(|value| value.as_str())
                .ok_or("Choose an account page.")?;
            if page == "chatgpt" {
                if let Some(window) = app.get_webview_window("connection-settings") {
                    window
                        .show()
                        .map_err(|_| "Could not show ChatGPT settings.")?;
                    window
                        .set_focus()
                        .map_err(|_| "Could not focus ChatGPT settings.")?;
                } else {
                    let mut config = app.config().app.windows[0].clone();
                    config.label = "connection-settings".into();
                    config.title = "Connect BetterChat — ChatGPT".into();
                    config.url = WebviewUrl::External(
                        "https://chatgpt.com/#settings/Connectors".parse().unwrap(),
                    );
                    tauri::WebviewWindowBuilder::from_config(&app, &config)
                        .map_err(|_| "Could not prepare ChatGPT settings.")?
                        .build()
                        .map_err(|_| "Could not open ChatGPT settings.")?;
                }
            } else {
                connection::open_account_page(page)?;
            }
        }
        _ => return Err("Unknown connection action.".into()),
    }
    serde_json::to_value(connection.status())
        .map_err(|_| "Could not read connection status.".into())
}

#[tauri::command]
async fn open_chat(
    webview: Webview,
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<Store>>,
    id: String,
) -> Result<(), String> {
    trusted_workspace(&webview)?;
    let data = state.load(None).await?;
    let saved = data
        .chats
        .iter()
        .find(|chat| chat.id == id)
        .ok_or("This saved chat no longer exists. Refresh your workspace.")?;
    let saved = chat::reference(&saved.url, &saved.title)?;
    let chat = app.get_webview("chatgpt").ok_or("ChatGPT is not ready.")?;
    chat.navigate(saved.url.parse().map_err(|_| "Invalid chat link.")?)
        .map_err(|_| "Could not open this chat.")?;
    resize_chat(&app).map_err(|_| "Could not resize ChatGPT.")?;
    chat.show().map_err(|_| "Could not show ChatGPT.")?;
    chat.set_focus()
        .map_err(|_| "Could not focus ChatGPT.".into())
}

#[tauri::command]
async fn update_command(
    webview: Webview,
    app: tauri::AppHandle,
    updates: tauri::State<'_, Arc<updates::Updates>>,
    action: String,
) -> Result<updates::UpdateStatus, String> {
    trusted_workspace(&webview)?;
    match action.as_str() {
        "status" => Ok(updates.status()),
        "check" => Ok(updates.check(app)),
        "install" => {
            updates.install(&app).await?;
            Ok(updates.status())
        }
        _ => Err("Unknown update action.".into()),
    }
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
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            load_workspace,
            change_workspace,
            show_chat,
            request_chat_move,
            open_chat,
            task_command,
            start_task_chat,
            resume_task_chat,
            task_handoff,
            task_handoff_result,
            mcp_status,
            connection_command,
            update_command
        ])
        .setup(|app| {
            let config_dir = std::env::var_os("BETTERCHAT_CONFIG_DIR")
                .map(std::path::PathBuf::from)
                .unwrap_or(app.path().app_config_dir()?);
            let mut paths = vec![config_dir.join("database.env")];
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
            let store = Arc::new(Store::new(paths));
            let settings = store.settings().unwrap_or_default();
            let mut executable = bundled_helper::install(&config_dir)
                .unwrap_or_else(|_| config_dir.join("missing-tunnel-client"));
            if let Some(override_path) = settings
                .get("BETTERCHAT_TUNNEL_CLIENT")
                .filter(|value| !value.trim().is_empty())
            {
                executable = override_path.into();
            }
            let connection = connection::Connection::new(config_dir.clone(), executable, &settings);
            let mcp = mcp::McpRuntime::new(connection.clone());
            mcp.start(store.clone(), config_dir.clone());
            app.manage(store);
            app.manage(mcp);
            app.manage(connection);
            let update_cache = if cfg!(debug_assertions) {
                config_dir.join("updates")
            } else {
                app.path().app_cache_dir()?.join("updates")
            };
            let updates =
                updates::Updates::new(app.package_info().version.to_string(), update_cache);
            updates.start(app.handle().clone());
            app.manage(updates);
            app.manage(task_windows::TaskWindows::default());
            let main = app
                .get_webview_window("main")
                .ok_or("Main window is missing")?;
            let mut config = app.config().app.windows[0].clone();
            config.label = "chatgpt".into();
            config.url = WebviewUrl::External("https://chatgpt.com/".parse()?);
            let chat = WebviewBuilder::from_config(&config)
                .initialization_script(include_str!("../../web/chatgpt.js"));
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
        .build(tauri::generate_context!())
        .expect("BetterChat could not start")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                app.state::<mcp::McpRuntime>().stop();
            }
        });
}
