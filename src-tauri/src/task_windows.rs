use crate::{store::Store, tasks::TaskAction};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
use tauri::{Manager, Webview, WebviewUrl, WebviewWindowBuilder};

#[derive(Default)]
pub struct TaskWindows {
    bindings: Mutex<HashMap<String, Binding>>,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Binding {
    id: String,
    task_id: String,
    prompt: String,
    title: String,
    send: bool,
    issued: bool,
    drafted: bool,
    submitted: bool,
}
#[derive(Deserialize)]
struct Prepared {
    id: String,
    #[serde(rename = "taskId")]
    task_id: String,
    prompt: String,
    title: String,
}

pub async fn start(
    app: &tauri::AppHandle,
    store: &Store,
    task_id: String,
    send: bool,
) -> Result<Value, String> {
    let launch = store.task_action(TaskAction::Prepare(task_id)).await?;
    let prepared: Prepared =
        serde_json::from_value(launch.clone()).map_err(|_| "Invalid task handoff.")?;
    let label = format!("task-chat-{}", prepared.id);
    let bindings = app.state::<TaskWindows>();
    bindings.bindings.lock().unwrap().insert(
        label.clone(),
        Binding {
            id: prepared.id.clone(),
            task_id: prepared.task_id,
            prompt: prepared.prompt,
            title: prepared.title.clone(),
            send,
            issued: false,
            drafted: false,
            submitted: false,
        },
    );
    let mut config = app.config().app.windows[0].clone();
    config.label = label.clone();
    config.url = WebviewUrl::External("https://chatgpt.com/".parse().unwrap());
    config.title = format!("{} — BetterChat", prepared.title);
    config.width = 1100.;
    config.height = 850.;
    let result = WebviewWindowBuilder::from_config(app, &config)
        .map_err(|_| "Could not prepare the task chat window.")?
        .initialization_script(include_str!("../../web/task-handoff.js"))
        .initialization_script(include_str!("../../web/chatgpt.js"))
        .build();
    match result {
        Ok(window) => {
            let handle = app.clone();
            let label_clone = label.clone();
            window.on_window_event(move |event| {
                if matches!(event, tauri::WindowEvent::Destroyed) {
                    handle
                        .state::<TaskWindows>()
                        .bindings
                        .lock()
                        .unwrap()
                        .remove(&label_clone);
                }
            });
            Ok(launch)
        }
        Err(_) => {
            bindings.bindings.lock().unwrap().remove(&label);
            store.task_action(TaskAction::Report {launch_id:prepared.id,state:"failed".into(),chat_url:None,error:Some("Could not open the task chat window. The handoff is saved; copy it or try again.".into())}).await?;
            Err(
                "Could not open the task chat window. Your saved task brief is still available."
                    .into(),
            )
        }
    }
}

pub fn authorized(window: &Webview, app: &tauri::AppHandle) -> bool {
    window.url().ok().is_some_and(|url| {
        url.origin() == tauri::Url::parse("https://chatgpt.com").unwrap().origin()
    }) && app
        .state::<TaskWindows>()
        .bindings
        .lock()
        .unwrap()
        .contains_key(window.label())
}

pub fn claim(window: &Webview, app: &tauri::AppHandle) -> Result<Value, String> {
    if !authorized(window, app) {
        return Err("This task handoff is only available to its own ChatGPT window.".into());
    }
    let state = app.state::<TaskWindows>();
    let mut bindings = state.bindings.lock().unwrap();
    let binding = bindings
        .get_mut(window.label())
        .ok_or("Task handoff is no longer active.")?;
    if binding.issued && binding.drafted {
        return Ok(
            serde_json::json!({"alreadyIssued":true,"submitted":binding.submitted,"prompt":binding.prompt}),
        );
    }
    binding.issued = true;
    serde_json::to_value(binding.clone()).map_err(|_| "Could not prepare task handoff.".into())
}

pub async fn report(
    window: &Webview,
    app: &tauri::AppHandle,
    store: &Arc<Store>,
    state: String,
) -> Result<Value, String> {
    if !authorized(window, app) {
        return Err("This window has no active task handoff.".into());
    }
    let binding = app
        .state::<TaskWindows>()
        .bindings
        .lock()
        .unwrap()
        .get(window.label())
        .cloned()
        .ok_or("Task handoff is no longer active.")?;
    if !binding.issued {
        return Err("Claim the handoff before reporting its result.".into());
    }
    if state == "submitted" || state == "drafted" {
        if let Some(binding) = app
            .state::<TaskWindows>()
            .bindings
            .lock()
            .unwrap()
            .get_mut(window.label())
        {
            if state == "submitted" {
                binding.submitted = true;
            }
            binding.drafted = true;
        }
    }
    if state == "linked"
        && !app
            .state::<TaskWindows>()
            .bindings
            .lock()
            .unwrap()
            .get(window.label())
            .is_some_and(|b| b.submitted)
    {
        return Err("The task brief has not been submitted from this window.".into());
    }
    let url = if state == "linked" {
        Some(
            crate::chat::reference(
                window
                    .url()
                    .map_err(|_| "Cannot read task chat URL.")?
                    .as_str(),
                &binding.title,
            )?
            .url,
        )
    } else {
        None
    };
    let error = if state == "failed" {
        Some("The website integration could not prepare or send the brief. Use the saved handoff to continue manually.".into())
    } else {
        None
    };
    store
        .task_action(TaskAction::Report {
            launch_id: binding.id,
            state,
            chat_url: url,
            error,
        })
        .await
}
