-- A folder outside work (the life of the owner: bills, documents, trips) is not on the board nor in the work views.
ALTER TABLE spaces ADD COLUMN outside_work INTEGER NOT NULL DEFAULT 0;

-- A folder that already holds only that kind of work: open projects, and none with a repository, another tool or
-- the list of what has no project yet. Never by its name.
UPDATE spaces SET outside_work = 1
WHERE archived_at IS NULL
  AND EXISTS (SELECT 1 FROM projects p WHERE p.space_id = spaces.id AND p.archived_at IS NULL)
  AND NOT EXISTS (
    SELECT 1 FROM projects p
    WHERE p.space_id = spaces.id AND p.archived_at IS NULL
      AND (p.origin <> 'local' OR p.is_inbox = 1 OR EXISTS (SELECT 1 FROM project_repos r WHERE r.project_id = p.id AND r.archived_at IS NULL))
  );
