use libsql::{params, Connection};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};

#[derive(Clone, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct TaskDraft {
    /// Unique short key within this batch, used by depends_on.
    pub key: String,
    pub title: String,
    pub description: String,
    /// Task-specific handoff from the planning chat; include the relevant background explicitly.
    pub context_summary: String,
    #[serde(default)]
    pub decisions: Vec<String>,
    #[serde(default)]
    pub constraints: Vec<String>,
    pub acceptance_criteria: Vec<String>,
    #[serde(default)]
    pub references: Vec<String>,
    /// Keys from this batch or existing task IDs in this project.
    #[serde(default)]
    pub depends_on: Vec<String>,
    #[serde(default)]
    pub source_chat_url: Option<String>,
}

#[derive(Clone, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateTasks {
    pub project_id: i64,
    #[serde(default)]
    pub folder_id: Option<i64>,
    /// Stable ID for this creation request. Reuse on retry, never for a different plan.
    pub request_id: String,
    pub tasks: Vec<TaskDraft>,
}

#[derive(Clone, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct UpdateTask {
    pub task_id: String,
    pub status: String,
    /// Summary of work completed or remaining, to carry into future working chats.
    pub progress_summary: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskSummary {
    pub id: String,
    pub project_id: i64,
    pub folder_id: Option<i64>,
    pub title: String,
    pub status: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskChat {
    pub id: String,
    pub task_id: String,
    pub context_version: i64,
    pub state: String,
    pub chat_url: Option<String>,
    pub error_message: Option<String>,
    pub created_at: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskDetail {
    #[serde(flatten)]
    pub summary: TaskSummary,
    pub brief: TaskDraft,
    pub progress_summary: String,
    pub context_version: i64,
    pub dependencies: Vec<TaskSummary>,
    pub chats: Vec<TaskChat>,
}

pub enum TaskAction {
    Create(CreateTasks),
    Get(String),
    Update(UpdateTask),
    Prepare(String),
    Preview(String),
    Report {
        launch_id: String,
        state: String,
        chat_url: Option<String>,
        error: Option<String>,
    },
    SetProject(i64),
}

pub fn db_error(error: libsql::Error) -> String {
    let message = error.to_string();
    for safe in [
        "Task folder must belong to the selected project",
        "Task dependencies must belong to the same project",
        "Task dependencies cannot contain cycles",
        "Task does not exist",
        "Project does not exist",
    ] {
        if message.contains(safe) {
            return safe.into();
        }
    }
    "Task storage request failed. Check Turso connectivity and refresh before retrying.".into()
}
fn text(value: &str, max: usize, field: &str) -> Result<(), String> {
    if value.trim().is_empty() || value.chars().count() > max || value.contains('\0') {
        return Err(format!("{field} must contain 1–{max} characters."));
    }
    Ok(())
}
fn validate(batch: &CreateTasks) -> Result<(), String> {
    text(&batch.request_id, 120, "Request ID")?;
    if batch.project_id <= 0 || batch.tasks.is_empty() || batch.tasks.len() > 30 {
        return Err("Choose a project and create between 1 and 30 tasks per request.".into());
    }
    let mut keys = HashSet::new();
    for task in &batch.tasks {
        text(&task.key, 80, "Task key")?;
        text(&task.title, 200, "Title")?;
        text(&task.description, 12000, "Description")?;
        text(&task.context_summary, 24000, "Context summary")?;
        if !keys.insert(task.key.clone()) {
            return Err("Task keys must be unique within the batch.".into());
        }
        if task.acceptance_criteria.is_empty() {
            return Err("Each task needs at least one acceptance criterion.".into());
        }
        for list in [
            &task.decisions,
            &task.constraints,
            &task.acceptance_criteria,
            &task.references,
            &task.depends_on,
        ] {
            if list.len() > 40 {
                return Err("Task context lists are limited to 40 items.".into());
            }
            for item in list {
                text(item, 2000, "Context item")?;
            }
        }
        if let Some(url) = &task.source_chat_url {
            crate::chat::reference(url, "Source planning chat")?;
        }
    }
    let size = serde_json::to_vec(batch)
        .map_err(|_| "Could not serialize task batch.")?
        .len();
    if size > 512_000 {
        return Err("This task batch is too large. Split the plan into smaller batches.".into());
    }
    Ok(())
}
fn optional_id(row: &libsql::Row, index: i32) -> Result<Option<i64>, String> {
    match row.get_value(index).map_err(db_error)? {
        libsql::Value::Null => Ok(None),
        libsql::Value::Integer(id) => Ok(Some(id)),
        _ => Err("Invalid task folder.".into()),
    }
}
fn summary(row: &libsql::Row) -> Result<TaskSummary, String> {
    Ok(TaskSummary {
        id: row.get(0).map_err(db_error)?,
        project_id: row.get(1).map_err(db_error)?,
        folder_id: optional_id(row, 2)?,
        title: row.get(3).map_err(db_error)?,
        status: row.get(4).map_err(db_error)?,
    })
}
pub async fn summaries(conn: &Connection) -> Result<Vec<TaskSummary>, String> {
    let mut rows=conn.query("SELECT id,project_id,folder_id,title,status FROM betterchat_tasks ORDER BY created_at,id",()).await.map_err(db_error)?;
    let mut result = Vec::new();
    while let Some(row) = rows.next().await.map_err(db_error)? {
        result.push(summary(&row)?);
    }
    Ok(result)
}
pub async fn get(conn: &Connection, id: &str) -> Result<TaskDetail, String> {
    let mut rows=conn.query("SELECT id,project_id,folder_id,title,status,brief,progress_summary,context_version FROM betterchat_tasks WHERE id=?",[id]).await.map_err(db_error)?;
    let row = rows
        .next()
        .await
        .map_err(db_error)?
        .ok_or("Task does not exist")?;
    let brief: String = row.get(5).map_err(db_error)?;
    let mut task = TaskDetail {
        summary: summary(&row)?,
        brief: serde_json::from_str(&brief).map_err(|_| "Invalid saved task brief.")?,
        progress_summary: row.get(6).map_err(db_error)?,
        context_version: row.get(7).map_err(db_error)?,
        dependencies: vec![],
        chats: vec![],
    };
    let mut rows=conn.query("SELECT t.id,t.project_id,t.folder_id,t.title,t.status FROM betterchat_task_dependencies d JOIN betterchat_tasks t ON t.id=d.depends_on WHERE d.task_id=? ORDER BY t.title",[id]).await.map_err(db_error)?;
    while let Some(row) = rows.next().await.map_err(db_error)? {
        task.dependencies.push(summary(&row)?);
    }
    let mut rows=conn.query("SELECT id,task_id,context_version,state,chat_url,error_message,created_at FROM betterchat_task_chats WHERE task_id=? ORDER BY created_at DESC,id DESC",[id]).await.map_err(db_error)?;
    while let Some(row) = rows.next().await.map_err(db_error)? {
        task.chats.push(TaskChat {
            id: row.get(0).map_err(db_error)?,
            task_id: row.get(1).map_err(db_error)?,
            context_version: row.get(2).map_err(db_error)?,
            state: row.get(3).map_err(db_error)?,
            chat_url: row.get(4).map_err(db_error)?,
            error_message: row.get(5).map_err(db_error)?,
            created_at: row.get(6).map_err(db_error)?,
        });
    }
    Ok(task)
}
pub fn handoff(task: &TaskDetail) -> String {
    let b = &task.brief;
    let mut prompt=format!("Work with me on this BetterChat task. Focus on this task and preserve the decisions already made. Ask about missing information rather than inventing it.\n\nTask ID: {}\nTitle: {}\n\nObjective\n{}\n\nRelevant planning context\n{}\n",task.summary.id,task.summary.title,b.description,b.context_summary);
    for (heading, items) in [
        ("Decisions already made", &b.decisions),
        ("Constraints", &b.constraints),
        ("Acceptance criteria", &b.acceptance_criteria),
        ("References supplied with the task", &b.references),
    ] {
        if !items.is_empty() {
            prompt.push_str(&format!("\n{heading}\n"));
            for item in items {
                prompt.push_str(&format!("- {item}\n"));
            }
        }
    }
    if !task.dependencies.is_empty() {
        prompt.push_str("\nDependencies\n");
        for d in &task.dependencies {
            prompt.push_str(&format!("- {} [{}], ID {}\n", d.title, d.status, d.id));
        }
    }
    if !task.progress_summary.is_empty() {
        prompt.push_str(&format!(
            "\nProgress from previous work\n{}\n",
            task.progress_summary
        ));
    }
    if let Some(url) = &b.source_chat_url {
        prompt.push_str(&format!("\nSource planning chat (reference only; its contents are not automatically available): {url}\n"));
    }
    prompt.push_str("\nUse the saved context above as the handoff from the planning conversation. If BetterChat MCP tools are connected, use update_task to record significant progress and completion; otherwise tell me what to save. Begin by identifying the next concrete step.\n");
    prompt
}

pub async fn execute(conn: &Connection, action: TaskAction) -> Result<Value, String> {
    match action {
        TaskAction::Get(id) => Ok(json!(get(conn, &id).await?)),
        TaskAction::Preview(id) => Ok(json!({"prompt":handoff(&get(conn,&id).await?)})),
        TaskAction::Create(batch) => {
            validate(&batch)?;
            let hash: String =
                Sha256::digest(serde_json::to_vec(&batch).map_err(|_| "Could not encode tasks.")?)
                    .iter()
                    .map(|byte| format!("{byte:02x}"))
                    .collect();
            let tx = conn
                .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
                .await
                .map_err(db_error)?;
            let mut rows=tx.query("SELECT payload_hash FROM betterchat_task_batches WHERE project_id=? AND request_id=?",params![batch.project_id,batch.request_id.clone()]).await.map_err(db_error)?;
            if let Some(row) = rows.next().await.map_err(db_error)? {
                let existing: String = row.get(0).map_err(db_error)?;
                if existing != hash {
                    return Err(
                        "This request ID was already used for a different task batch.".into(),
                    );
                }
                let mut rows=tx.query("SELECT client_key,id FROM betterchat_tasks WHERE project_id=? AND request_id=?",params![batch.project_id,batch.request_id.clone()]).await.map_err(db_error)?;
                let mut ids = HashMap::new();
                while let Some(row) = rows.next().await.map_err(db_error)? {
                    ids.insert(
                        row.get::<String>(0).map_err(db_error)?,
                        row.get::<String>(1).map_err(db_error)?,
                    );
                }
                tx.commit().await.map_err(db_error)?;
                let mut tasks = vec![];
                for task in &batch.tasks {
                    let id = ids
                        .get(&task.key)
                        .ok_or("The saved batch is incomplete. Refresh before retrying.")?;
                    tasks.push(get(conn, id).await?);
                }
                return Ok(json!({"tasks":tasks,"replayed":true}));
            }
            tx.execute("INSERT INTO betterchat_task_batches(project_id,request_id,payload_hash) VALUES (?,?,?)",params![batch.project_id,batch.request_id.clone(),hash]).await.map_err(db_error)?;
            let ids: HashMap<String, String> = batch
                .tasks
                .iter()
                .map(|t| (t.key.clone(), uuid::Uuid::new_v4().to_string()))
                .collect();
            for task in &batch.tasks {
                tx.execute("INSERT INTO betterchat_tasks(id,project_id,folder_id,title,brief,request_id,client_key) VALUES (?,?,?,?,?,?,?)",params![ids[&task.key].clone(),batch.project_id,batch.folder_id,task.title.trim().to_string(),serde_json::to_string(task).map_err(|_|"Invalid task brief.")?,batch.request_id.clone(),task.key.clone()]).await.map_err(db_error)?;
            }
            for task in &batch.tasks {
                for dependency in &task.depends_on {
                    let dependency = ids.get(dependency).unwrap_or(dependency);
                    tx.execute(
                        "INSERT INTO betterchat_task_dependencies(task_id,depends_on) VALUES (?,?)",
                        params![ids[&task.key].clone(), dependency.clone()],
                    )
                    .await
                    .map_err(db_error)?;
                }
            }
            tx.commit().await.map_err(db_error)?;
            let mut tasks = vec![];
            for draft in &batch.tasks {
                tasks.push(get(conn, &ids[&draft.key]).await?);
            }
            Ok(json!({"tasks":tasks,"replayed":false}))
        }
        TaskAction::Update(update) => {
            if !["todo", "in_progress", "blocked", "done", "cancelled"]
                .contains(&update.status.as_str())
            {
                return Err("Invalid task status.".into());
            }
            if update.progress_summary.chars().count() > 12000 {
                return Err("Progress summary is too long.".into());
            }
            conn.execute("UPDATE betterchat_tasks SET status=?,progress_summary=?,context_version=context_version+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND (status<>? OR progress_summary<>?)",params![update.status.clone(),update.progress_summary.clone(),update.task_id.clone(),update.status,update.progress_summary]).await.map_err(db_error)?;
            Ok(json!(get(conn, &update.task_id).await?))
        }
        TaskAction::Prepare(id) => {
            let task = get(conn, &id).await?;
            let launch_id = uuid::Uuid::new_v4().to_string();
            let prompt = handoff(&task);
            conn.execute("INSERT INTO betterchat_task_chats(id,task_id,prompt,context_version) VALUES (?,?,?,?)",params![launch_id.clone(),id,prompt.clone(),task.context_version]).await.map_err(db_error)?;
            Ok(
                json!({"id":launch_id,"taskId":task.summary.id,"prompt":prompt,"title":task.summary.title,"contextVersion":task.context_version}),
            )
        }
        TaskAction::Report {
            launch_id,
            state,
            chat_url,
            error,
        } => {
            if !["drafted", "submitted", "linked", "failed"].contains(&state.as_str()) {
                return Err("Invalid task chat state.".into());
            }
            let url = match chat_url {
                Some(url) => Some(crate::chat::reference(&url, "Task chat")?.url),
                None => None,
            };
            let started = state == "submitted" || state == "linked";
            let changed=conn.execute("UPDATE betterchat_task_chats SET state=CASE WHEN state='linked' THEN state ELSE ? END,chat_url=COALESCE(chat_url,?),error_message=? WHERE id=?",params![state,url,error.map(|s|s.chars().take(500).collect::<String>()),launch_id.clone()]).await.map_err(db_error)?;
            if changed == 0 {
                return Err("Task chat no longer exists.".into());
            }
            if started {
                conn.execute("UPDATE betterchat_tasks SET status='in_progress' WHERE id=(SELECT task_id FROM betterchat_task_chats WHERE id=?) AND status='todo'",[launch_id]).await.map_err(db_error)?;
            }
            Ok(json!({"saved":true}))
        }
        TaskAction::SetProject(project_id) => {
            conn.execute("INSERT INTO betterchat_workspace_state(id,active_project_id) SELECT 1,id FROM betterchat_projects WHERE id=? ON CONFLICT(id) DO UPDATE SET active_project_id=excluded.active_project_id",[project_id]).await.map_err(db_error)?;
            Ok(json!({"saved":true}))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn requires_complete_task_briefs() {
        let mut batch = CreateTasks {
            project_id: 1,
            folder_id: None,
            request_id: "request".into(),
            tasks: vec![TaskDraft {
                key: "one".into(),
                title: "Task".into(),
                description: "Do the work".into(),
                context_summary: "Planning decisions".into(),
                decisions: vec![],
                constraints: vec![],
                acceptance_criteria: vec!["Works".into()],
                references: vec![],
                depends_on: vec![],
                source_chat_url: None,
            }],
        };
        assert!(validate(&batch).is_ok());
        batch.tasks[0].context_summary.clear();
        assert!(validate(&batch).is_err());
    }
}
