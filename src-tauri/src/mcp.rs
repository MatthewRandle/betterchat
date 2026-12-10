use crate::{
    store::Store,
    tasks::{CreateTasks, TaskAction, UpdateTask},
};
use axum::{
    extract::{Request, State},
    http::StatusCode,
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::get,
    Router,
};
use rmcp::{
    model::*,
    service::RequestContext,
    transport::streamable_http_server::{
        session::local::LocalSessionManager, StreamableHttpServerConfig, StreamableHttpService,
    },
    ErrorData, RoleServer, ServerHandler,
};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
};

#[derive(Clone)]
struct TaskMcp {
    store: Arc<Store>,
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct ProjectArgs {
    project_id: i64,
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct IdArgs {
    task_id: String,
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct ListArgs {
    project_id: i64,
    #[serde(default)]
    folder_id: Option<i64>,
}
fn schema<T: JsonSchema>() -> Arc<serde_json::Map<String, Value>> {
    Arc::new(
        serde_json::to_value(schemars::schema_for!(T))
            .unwrap()
            .as_object()
            .unwrap()
            .clone(),
    )
}
fn tool(
    name: &'static str,
    description: &'static str,
    input: Arc<serde_json::Map<String, Value>>,
    read_only: bool,
) -> Tool {
    let mut tool = Tool::new(name, description, input);
    tool.annotations = Some(
        ToolAnnotations::new()
            .read_only(read_only)
            .destructive(false)
            .idempotent(true)
            .open_world(false),
    );
    tool.output_schema = Some(Arc::new(
        json!({"type":"object"}).as_object().unwrap().clone(),
    ));
    tool
}
impl ServerHandler for TaskMcp {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new("betterchat","0.1.0"))
            .with_instructions("BetterChat manages the user's project tasks. When asked to turn a plan into tasks, first list_projects and list_folders to resolve the destination (the active project is a useful hint). Call create_tasks with the relevant planning context, decisions, constraints and acceptance criteria explicitly included for each task; this server does not receive the chat transcript. Use one request_id for the batch and reuse that exact ID and payload on retry. depends_on accepts task keys in the batch or existing task IDs in the same project. Never invent a source_chat_url: omit it unless supplied. Use get_task to resume work and update_task to save a useful progress handoff or completion. Tasks can be opened in new chats in BetterChat. Do not claim a chat has been created by create_tasks; that requires the user's Start task action in the desktop app.")
    }
    async fn list_tools(
        &self,
        _: Option<PaginatedRequestParams>,
        _: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        Ok(ListToolsResult {tools:vec![
            tool("list_projects","Use this to choose a BetterChat project. Returns activeProjectId selected in the desktop app and project IDs.",Arc::new(json!({"type":"object","properties":{},"additionalProperties":false}).as_object().unwrap().clone()),true),
            tool("list_folders","Use this to inspect a project's folders before choosing a task destination. Parent IDs describe nested folders.",schema::<ProjectArgs>(),true),
            tool("list_tasks","List tasks belonging to a project, optionally limited to one folder. Use get_task for the complete handoff.",schema::<ListArgs>(),true),
            tool("create_tasks","Use this when the user asks to create work tasks from the current plan. Creates 1–30 tasks atomically with their handoff context and dependencies. Requires a stable request_id, complete context_summary, and acceptance_criteria. Do not send the whole chat unless the user specifically asks.",schema::<CreateTasks>(),false),
            tool("get_task","Load a task's complete brief, decisions, acceptance criteria, progress, dependencies and linked working chats.",schema::<IdArgs>(),true),
            tool("update_task","Record task status and a progress summary useful to the next working chat. Status must be todo, in_progress, blocked, done or cancelled. Do not mark work done until the acceptance criteria are met.",schema::<UpdateTask>(),false),
        ],..Default::default()})
    }
    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        _: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        let args = Value::Object(request.arguments.unwrap_or_default());
        let invalid = |_| {
            ErrorData::invalid_params(
                "Invalid tool arguments. Follow the advertised input schema.",
                None,
            )
        };
        let result: Result<Value, String> = match request.name.as_ref() {
            "list_projects" => {
                let data = self.store.load(None).await;
                data.map(|d| json!({"projects":d.projects,"activeProjectId":d.active_project_id}))
            }
            "list_folders" => {
                let args: ProjectArgs = serde_json::from_value(args).map_err(invalid)?;
                self.store.load(None).await.map(|d|json!({"folders":d.folders.into_iter().filter(|f|f.project_id==args.project_id).collect::<Vec<_>>()}))
            }
            "list_tasks" => {
                let args: ListArgs = serde_json::from_value(args).map_err(invalid)?;
                self.store.load(None).await.map(|d|json!({"tasks":d.tasks.into_iter().filter(|t|t.project_id==args.project_id && (args.folder_id.is_none() || t.folder_id==args.folder_id)).collect::<Vec<_>>()}))
            }
            "create_tasks" => {
                self.store
                    .task_action(TaskAction::Create(
                        serde_json::from_value(args).map_err(invalid)?,
                    ))
                    .await
            }
            "get_task" => {
                let args: IdArgs = serde_json::from_value(args).map_err(invalid)?;
                self.store.task_action(TaskAction::Get(args.task_id)).await
            }
            "update_task" => {
                self.store
                    .task_action(TaskAction::Update(
                        serde_json::from_value(args).map_err(invalid)?,
                    ))
                    .await
            }
            _ => return Err(ErrorData::invalid_params("Unknown BetterChat tool.", None)),
        };
        Ok(match result {
            Ok(value) => CallToolResult::structured(value),
            Err(message) => CallToolResult::error(vec![ContentBlock::text(message)]),
        }
        .into())
    }
}

#[derive(Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct McpStatus {
    pub running: bool,
    pub endpoint: Option<String>,
    pub key_file: Option<String>,
    pub tunnel_state: String,
    pub message: String,
}
#[derive(Clone)]
pub struct McpRuntime {
    status: Arc<Mutex<McpStatus>>,
    runner: Arc<Mutex<Option<tauri::async_runtime::JoinHandle<()>>>>,
    connection: Arc<crate::connection::Connection>,
}
#[derive(Clone)]
struct Auth {
    key: String,
    host: String,
}
async fn authorize(State(auth): State<Auth>, request: Request, next: Next) -> Response {
    use sha2::{Digest, Sha256};
    use subtle::ConstantTimeEq;
    let key = request
        .headers()
        .get("x-betterchat-key")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let host = request
        .headers()
        .get("host")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if request.headers().contains_key("origin") || host != auth.host {
        return (StatusCode::FORBIDDEN, "Not a permitted local MCP caller").into_response();
    }
    if !bool::from(
        Sha256::digest(key.as_bytes())
            .as_slice()
            .ct_eq(Sha256::digest(auth.key.as_bytes()).as_slice()),
    ) {
        return (
            StatusCode::UNAUTHORIZED,
            "Local MCP authentication required",
        )
            .into_response();
    }
    next.run(request).await
}
impl McpRuntime {
    pub fn new(connection: Arc<crate::connection::Connection>) -> Self {
        Self {
            status: Default::default(),
            runner: Default::default(),
            connection,
        }
    }
    pub fn status(&self) -> McpStatus {
        let mut status = self.status.lock().unwrap().clone();
        if status.running {
            let connection = self.connection.status();
            status.tunnel_state = connection.state;
            status.message = connection.message;
        }
        status
    }
    pub fn stop(&self) {
        if let Some(runner) = self.runner.lock().unwrap().take() {
            runner.abort();
        }
        self.status.lock().unwrap().running = false;
    }
    pub fn start(&self, store: Arc<Store>, config_dir: PathBuf) {
        let runtime = self.clone();
        let runner = tauri::async_runtime::spawn(async move {
            if let Err(message) = runtime.serve(store, config_dir).await {
                let mut status = runtime.status.lock().unwrap();
                status.running = false;
                status.message = message;
            }
        });
        *self.runner.lock().unwrap() = Some(runner);
    }
    async fn serve(&self, store: Arc<Store>, config_dir: PathBuf) -> Result<(), String> {
        std::fs::create_dir_all(&config_dir)
            .map_err(|_| "Could not create MCP configuration directory.")?;
        let settings = store.settings()?;
        let key_path = config_dir.join("mcp.key");
        let key = if key_path.exists() {
            std::fs::read_to_string(&key_path)
                .map_err(|_| "Could not read local MCP key.")?
                .trim()
                .to_string()
        } else {
            let key = format!(
                "{}{}",
                uuid::Uuid::new_v4().simple(),
                uuid::Uuid::new_v4().simple()
            );
            let mut options = std::fs::OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            use std::io::Write;
            let mut file = options
                .open(&key_path)
                .map_err(|_| "Could not create local MCP key.")?;
            file.write_all(key.as_bytes())
                .map_err(|_| "Could not save local MCP key.")?;
            key
        };
        if key.len() < 32 {
            return Err("The local MCP key is invalid. Restore a valid key or remove mcp.key to regenerate it.".into());
        }
        let port = settings
            .get("BETTERCHAT_MCP_PORT")
            .and_then(|v| v.parse::<u16>().ok())
            .unwrap_or(1435);
        let listener =
            match tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port)).await {
                Ok(l) => l,
                Err(_) if port != 0 => {
                    tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
                        .await
                        .map_err(|_| "Could not start the local MCP listener.")?
                }
                Err(_) => return Err("Could not start the local MCP listener.".into()),
            };
        let address = listener
            .local_addr()
            .map_err(|_| "Could not inspect MCP listener.")?;
        let endpoint = format!("http://{address}/mcp");
        let service = StreamableHttpService::new(
            move || {
                Ok(TaskMcp {
                    store: store.clone(),
                })
            },
            LocalSessionManager::default().into(),
            StreamableHttpServerConfig::default()
                .with_legacy_session_mode(false)
                .with_json_response(false)
                .with_max_request_body_bytes(600_000),
        );
        let router = Router::new()
            .route_service("/mcp", service)
            .route_layer(middleware::from_fn_with_state(
                Auth {
                    key: key.clone(),
                    host: address.to_string(),
                },
                authorize,
            ))
            .route(
                "/health",
                get(|| async { axum::Json(json!({"service":"betterchat-mcp","running":true})) }),
            );
        {
            let mut status = self.status.lock().unwrap();
            *status=McpStatus {running:true,endpoint:Some(endpoint.clone()),key_file:Some(key_path.display().to_string()),tunnel_state:"not_configured".into(),message:"Local MCP starts automatically with BetterChat. Connect a secure tunnel once to make it available in ChatGPT.".into()};
        }
        tokio::select! {
            result = axum::serve(listener, router) => result.map_err(|_| "The local MCP listener stopped unexpectedly.".into()),
            _ = self.connection.supervise(endpoint, key) => Err("The connection manager stopped unexpectedly.".into()),
        }
    }
}
