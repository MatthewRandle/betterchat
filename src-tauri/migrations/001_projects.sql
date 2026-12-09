CREATE TABLE IF NOT EXISTS betterchat_projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK(length(trim(name)) BETWEEN 1 AND 120),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS betterchat_folders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES betterchat_projects(id) ON DELETE CASCADE,
    parent_id INTEGER REFERENCES betterchat_folders(id) ON DELETE CASCADE,
    name TEXT NOT NULL COLLATE NOCASE CHECK(length(trim(name)) BETWEEN 1 AND 120),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CHECK(parent_id IS NULL OR parent_id <> id)
);

CREATE UNIQUE INDEX IF NOT EXISTS betterchat_folder_siblings
ON betterchat_folders(project_id, ifnull(parent_id, 0), name COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS betterchat_folder_parent ON betterchat_folders(parent_id);

CREATE TRIGGER IF NOT EXISTS betterchat_folder_insert_guard
BEFORE INSERT ON betterchat_folders BEGIN
    SELECT RAISE(ABORT, 'Project does not exist')
    WHERE NOT EXISTS (SELECT 1 FROM betterchat_projects WHERE id = NEW.project_id);
    SELECT RAISE(ABORT, 'Parent folder must belong to the same project')
    WHERE NEW.parent_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM betterchat_folders WHERE id = NEW.parent_id AND project_id = NEW.project_id
    );
END;

CREATE TRIGGER IF NOT EXISTS betterchat_folder_update_guard
BEFORE UPDATE OF parent_id, project_id ON betterchat_folders BEGIN
    SELECT RAISE(ABORT, 'Folders cannot move between projects') WHERE NEW.project_id <> OLD.project_id;
    SELECT RAISE(ABORT, 'Parent folder must belong to the same project')
    WHERE NEW.parent_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM betterchat_folders WHERE id = NEW.parent_id AND project_id = NEW.project_id
    );
    SELECT RAISE(ABORT, 'A folder cannot be moved inside itself or its descendants')
    WHERE NEW.parent_id IN (
        WITH RECURSIVE descendants(id) AS (
            SELECT OLD.id UNION SELECT f.id FROM betterchat_folders f JOIN descendants d ON f.parent_id = d.id
        ) SELECT id FROM descendants
    );
END;

-- Cleanup also works if a remote connection resets PRAGMA foreign_keys.
CREATE TRIGGER IF NOT EXISTS betterchat_project_delete
AFTER DELETE ON betterchat_projects BEGIN
    DELETE FROM betterchat_folders WHERE project_id = OLD.id;
END;

CREATE TRIGGER IF NOT EXISTS betterchat_folder_delete
AFTER DELETE ON betterchat_folders BEGIN
    DELETE FROM betterchat_folders WHERE id IN (
        WITH RECURSIVE descendants(id) AS (
            SELECT id FROM betterchat_folders WHERE parent_id = OLD.id
            UNION SELECT f.id FROM betterchat_folders f JOIN descendants d ON f.parent_id = d.id
        ) SELECT id FROM descendants
    );
END;
