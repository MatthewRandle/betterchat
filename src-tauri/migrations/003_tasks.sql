CREATE TABLE IF NOT EXISTS betterchat_task_batches (
    project_id INTEGER NOT NULL REFERENCES betterchat_projects(id) ON DELETE CASCADE,
    request_id TEXT NOT NULL,
    payload_hash TEXT NOT NULL,
    PRIMARY KEY(project_id, request_id)
);
CREATE TABLE IF NOT EXISTS betterchat_tasks (
    id TEXT PRIMARY KEY NOT NULL,
    project_id INTEGER NOT NULL REFERENCES betterchat_projects(id) ON DELETE CASCADE,
    folder_id INTEGER REFERENCES betterchat_folders(id) ON DELETE SET NULL,
    title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 200),
    brief TEXT NOT NULL CHECK(json_valid(brief)),
    status TEXT NOT NULL DEFAULT 'todo' CHECK(status IN ('todo','in_progress','blocked','done','cancelled')),
    progress_summary TEXT NOT NULL DEFAULT '',
    context_version INTEGER NOT NULL DEFAULT 1,
    request_id TEXT NOT NULL,
    client_key TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    UNIQUE(project_id, request_id, client_key)
);
CREATE INDEX IF NOT EXISTS betterchat_task_location ON betterchat_tasks(project_id,folder_id);
CREATE TABLE IF NOT EXISTS betterchat_task_dependencies (
    task_id TEXT NOT NULL REFERENCES betterchat_tasks(id) ON DELETE CASCADE,
    depends_on TEXT NOT NULL REFERENCES betterchat_tasks(id) ON DELETE CASCADE,
    PRIMARY KEY(task_id, depends_on), CHECK(task_id <> depends_on)
);
CREATE TABLE IF NOT EXISTS betterchat_task_chats (
    id TEXT PRIMARY KEY NOT NULL,
    task_id TEXT NOT NULL REFERENCES betterchat_tasks(id) ON DELETE CASCADE,
    prompt TEXT NOT NULL,
    context_version INTEGER NOT NULL,
    state TEXT NOT NULL DEFAULT 'prepared' CHECK(state IN ('prepared','drafted','submitted','linked','failed')),
    chat_url TEXT,
    error_message TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS betterchat_workspace_state (
    id INTEGER PRIMARY KEY CHECK(id=1),
    active_project_id INTEGER REFERENCES betterchat_projects(id) ON DELETE SET NULL
);
CREATE TRIGGER IF NOT EXISTS betterchat_task_insert_guard BEFORE INSERT ON betterchat_tasks BEGIN
    SELECT RAISE(ABORT,'Project does not exist') WHERE NOT EXISTS (SELECT 1 FROM betterchat_projects WHERE id=NEW.project_id);
    SELECT RAISE(ABORT,'Task folder must belong to the selected project') WHERE NEW.folder_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM betterchat_folders WHERE id=NEW.folder_id AND project_id=NEW.project_id);
END;
CREATE TRIGGER IF NOT EXISTS betterchat_task_update_guard BEFORE UPDATE OF project_id,folder_id ON betterchat_tasks BEGIN
    SELECT RAISE(ABORT,'Project does not exist') WHERE NOT EXISTS (SELECT 1 FROM betterchat_projects WHERE id=NEW.project_id);
    SELECT RAISE(ABORT,'Task folder must belong to the selected project') WHERE NEW.folder_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM betterchat_folders WHERE id=NEW.folder_id AND project_id=NEW.project_id);
END;
CREATE TRIGGER IF NOT EXISTS betterchat_task_dependency_guard BEFORE INSERT ON betterchat_task_dependencies BEGIN
    SELECT RAISE(ABORT,'Task dependencies must belong to the same project') WHERE NOT EXISTS (
        SELECT 1 FROM betterchat_tasks a JOIN betterchat_tasks b ON a.project_id=b.project_id WHERE a.id=NEW.task_id AND b.id=NEW.depends_on
    );
    SELECT RAISE(ABORT,'Task dependencies cannot contain cycles') WHERE NEW.task_id IN (
        WITH RECURSIVE dependencies(id) AS (SELECT NEW.depends_on UNION SELECT d.depends_on FROM betterchat_task_dependencies d JOIN dependencies ON d.task_id=dependencies.id) SELECT id FROM dependencies
    );
END;
CREATE TRIGGER IF NOT EXISTS betterchat_task_launch_guard BEFORE INSERT ON betterchat_task_chats BEGIN
    SELECT RAISE(ABORT,'Task does not exist') WHERE NOT EXISTS (SELECT 1 FROM betterchat_tasks WHERE id=NEW.task_id);
END;
CREATE TRIGGER IF NOT EXISTS betterchat_task_delete BEFORE DELETE ON betterchat_tasks BEGIN
    DELETE FROM betterchat_task_chats WHERE task_id=OLD.id;
    DELETE FROM betterchat_task_dependencies WHERE task_id=OLD.id OR depends_on=OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS betterchat_folder_tasks_delete BEFORE DELETE ON betterchat_folders BEGIN
    UPDATE betterchat_tasks SET folder_id=NULL WHERE folder_id IN (
        WITH RECURSIVE subtree(id) AS (SELECT OLD.id UNION SELECT f.id FROM betterchat_folders f JOIN subtree s ON f.parent_id=s.id) SELECT id FROM subtree
    );
END;
CREATE TRIGGER IF NOT EXISTS betterchat_project_tasks_delete BEFORE DELETE ON betterchat_projects BEGIN
    DELETE FROM betterchat_tasks WHERE project_id=OLD.id;
    DELETE FROM betterchat_task_batches WHERE project_id=OLD.id;
    UPDATE betterchat_workspace_state SET active_project_id=NULL WHERE active_project_id=OLD.id;
END;
