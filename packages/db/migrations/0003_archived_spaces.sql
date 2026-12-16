-- An archived folder keeps its place. The projects that left with it have the same time.
ALTER TABLE spaces ADD COLUMN archived_at TEXT;
