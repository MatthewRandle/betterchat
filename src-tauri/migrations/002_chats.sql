CREATE TABLE IF NOT EXISTS betterchat_chats (
    id TEXT PRIMARY KEY NOT NULL,
    url TEXT NOT NULL,
    title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 300),
    project_id INTEGER NOT NULL REFERENCES betterchat_projects(id) ON DELETE CASCADE,
    folder_id INTEGER REFERENCES betterchat_folders(id) ON DELETE SET NULL,
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS betterchat_chat_location ON betterchat_chats(project_id, folder_id);

CREATE TRIGGER IF NOT EXISTS betterchat_chat_insert_guard
BEFORE INSERT ON betterchat_chats BEGIN
    SELECT RAISE(ABORT, 'Project does not exist')
    WHERE NOT EXISTS (SELECT 1 FROM betterchat_projects WHERE id = NEW.project_id);
    SELECT RAISE(ABORT, 'Chat folder must belong to the selected project')
    WHERE NEW.folder_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM betterchat_folders WHERE id = NEW.folder_id AND project_id = NEW.project_id
    );
END;
CREATE TRIGGER IF NOT EXISTS betterchat_chat_update_guard
BEFORE UPDATE OF project_id, folder_id ON betterchat_chats BEGIN
    SELECT RAISE(ABORT, 'Project does not exist')
    WHERE NOT EXISTS (SELECT 1 FROM betterchat_projects WHERE id = NEW.project_id);
    SELECT RAISE(ABORT, 'Chat folder must belong to the selected project')
    WHERE NEW.folder_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM betterchat_folders WHERE id = NEW.folder_id AND project_id = NEW.project_id
    );
END;

CREATE TRIGGER IF NOT EXISTS betterchat_folder_chats_delete
BEFORE DELETE ON betterchat_folders BEGIN
    UPDATE betterchat_chats SET folder_id = NULL WHERE folder_id IN (
        WITH RECURSIVE subtree(id) AS (
            SELECT OLD.id UNION SELECT f.id FROM betterchat_folders f JOIN subtree s ON f.parent_id = s.id
        ) SELECT id FROM subtree
    );
END;
CREATE TRIGGER IF NOT EXISTS betterchat_project_chats_delete
BEFORE DELETE ON betterchat_projects BEGIN
    DELETE FROM betterchat_chats WHERE project_id = OLD.id;
END;
