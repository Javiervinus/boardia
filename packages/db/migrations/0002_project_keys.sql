-- A place for what has no project yet. A new task never starts there by itself.
ALTER TABLE projects ADD COLUMN is_inbox INTEGER NOT NULL DEFAULT 0;

-- The code a project had before, so nothing that names it breaks.
CREATE TABLE project_key_aliases (
  key TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id),
  created_at TEXT NOT NULL
) STRICT;
