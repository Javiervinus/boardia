CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;

CREATE TABLE actors (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('person', 'agent', 'integration')),
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (kind, name)
) STRICT;

CREATE TABLE tokens (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL REFERENCES actors (id),
  kind TEXT NOT NULL CHECK (kind IN ('device', 'agent', 'integration')),
  name TEXT NOT NULL,
  hash TEXT NOT NULL UNIQUE,
  hint TEXT NOT NULL,
  created_by_id TEXT NOT NULL REFERENCES actors (id),
  created_at TEXT NOT NULL,
  expires_at TEXT,
  revoked_at TEXT,
  last_used_at TEXT
) STRICT;

CREATE TABLE pairing_codes (
  id TEXT PRIMARY KEY,
  hash TEXT NOT NULL UNIQUE,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
) STRICT;

CREATE TABLE spaces (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  position TEXT NOT NULL,
  agents_can_read INTEGER NOT NULL DEFAULT 1,
  export_enabled INTEGER NOT NULL DEFAULT 1,
  push_details INTEGER NOT NULL DEFAULT 1,
  find_icons INTEGER NOT NULL DEFAULT 1,
  version INTEGER NOT NULL DEFAULT 1
) STRICT;

CREATE TABLE connections (
  id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL REFERENCES spaces (id),
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  config TEXT NOT NULL DEFAULT '{}',
  secret_ref TEXT,
  status TEXT NOT NULL DEFAULT 'off',
  cursor TEXT,
  expires_at TEXT,
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE attachments (
  id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL REFERENCES spaces (id),
  sha256 TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('image', 'video', 'html', 'file')),
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  name TEXT NOT NULL,
  alt TEXT NOT NULL DEFAULT '',
  width INTEGER,
  height INTEGER,
  duration_ms INTEGER,
  cover_attachment_id TEXT REFERENCES attachments (id),
  validator_version INTEGER,
  has_scripts INTEGER NOT NULL DEFAULT 0,
  author_id TEXT NOT NULL REFERENCES actors (id),
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX attachments_sha ON attachments (sha256);

CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL REFERENCES spaces (id),
  key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  audience TEXT NOT NULL DEFAULT '',
  goal TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'live', 'paused')),
  position TEXT NOT NULL,
  resume_note TEXT,
  resume_note_at TEXT,
  resume_note_author_id TEXT REFERENCES actors (id),
  icon_attachment_id TEXT REFERENCES attachments (id),
  icon_emoji TEXT,
  icon_auto_attachment_id TEXT REFERENCES attachments (id),
  task_counter INTEGER NOT NULL DEFAULT 0,
  origin TEXT NOT NULL DEFAULT 'local',
  connection_id TEXT REFERENCES connections (id),
  external_id TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_by_id TEXT NOT NULL REFERENCES actors (id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT
) STRICT;

CREATE TABLE project_repos (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id),
  machine TEXT NOT NULL,
  path TEXT NOT NULL,
  remote TEXT,
  created_at TEXT NOT NULL,
  archived_at TEXT
) STRICT;
CREATE UNIQUE INDEX project_repos_place ON project_repos (machine, path) WHERE archived_at IS NULL;

CREATE TABLE documents (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id),
  owner_type TEXT NOT NULL CHECK (owner_type IN ('page', 'task')),
  owner_id TEXT NOT NULL,
  body TEXT NOT NULL,
  version INTEGER NOT NULL,
  dialect INTEGER NOT NULL,
  locked INTEGER NOT NULL DEFAULT 0,
  updated_by_id TEXT NOT NULL REFERENCES actors (id),
  updated_at TEXT NOT NULL
) STRICT;
CREATE INDEX documents_project ON documents (project_id);

CREATE TABLE document_versions (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents (id),
  number INTEGER,
  state TEXT NOT NULL CHECK (state IN ('saved', 'conflict')),
  body TEXT NOT NULL,
  base_version INTEGER,
  session_id TEXT,
  author_id TEXT NOT NULL REFERENCES actors (id),
  created_at TEXT NOT NULL,
  UNIQUE (document_id, number)
) STRICT;

CREATE TABLE pages (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id),
  document_id TEXT NOT NULL UNIQUE REFERENCES documents (id),
  title TEXT NOT NULL,
  position TEXT NOT NULL,
  is_home INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT
) STRICT;
CREATE UNIQUE INDEX pages_home ON pages (project_id) WHERE is_home = 1;

CREATE TABLE statuses (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('backlog', 'todo', 'doing', 'done', 'canceled')),
  position TEXT NOT NULL
) STRICT;

CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id),
  number INTEGER NOT NULL,
  key TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  document_id TEXT NOT NULL UNIQUE REFERENCES documents (id),
  parent_id TEXT REFERENCES tasks (id),
  sub_position TEXT,
  status_id TEXT NOT NULL REFERENCES statuses (id),
  position TEXT NOT NULL,
  due_date TEXT,
  for_launch INTEGER NOT NULL DEFAULT 0,
  assignee_id TEXT REFERENCES actors (id),
  resume_note TEXT,
  resume_note_at TEXT,
  resume_note_author_id TEXT REFERENCES actors (id),
  blocked_at TEXT,
  blocked_reason TEXT,
  blocked_by_task_id TEXT REFERENCES tasks (id),
  blocked_author_id TEXT REFERENCES actors (id),
  unblocked_at TEXT,
  unblocked_by_task_id TEXT REFERENCES tasks (id),
  evidence TEXT,
  started_at TEXT,
  closed_at TEXT,
  closed_by_id TEXT REFERENCES actors (id),
  origin TEXT NOT NULL DEFAULT 'local',
  connection_id TEXT REFERENCES connections (id),
  external_id TEXT,
  external_url TEXT,
  external_parent_key TEXT,
  external_updated_at TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_by_id TEXT NOT NULL REFERENCES actors (id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT,
  archive_batch_id TEXT,
  CHECK (parent_id IS NULL OR parent_id <> id),
  CHECK (blocked_at IS NULL OR blocked_reason IS NOT NULL OR blocked_by_task_id IS NOT NULL)
) STRICT;
CREATE INDEX tasks_project ON tasks (project_id);
CREATE INDEX tasks_parent ON tasks (parent_id);
CREATE INDEX tasks_column ON tasks (status_id, position);
CREATE INDEX tasks_blocker ON tasks (blocked_by_task_id) WHERE blocked_by_task_id IS NOT NULL;
CREATE UNIQUE INDEX tasks_external ON tasks (connection_id, external_id) WHERE external_id IS NOT NULL;

CREATE TABLE task_key_aliases (
  key TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks (id),
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE labels (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  icon TEXT,
  color TEXT,
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE task_labels (
  task_id TEXT NOT NULL REFERENCES tasks (id),
  label_id TEXT NOT NULL REFERENCES labels (id),
  PRIMARY KEY (task_id, label_id)
) STRICT, WITHOUT ROWID;

CREATE TABLE comments (
  id TEXT PRIMARY KEY,
  target_type TEXT NOT NULL CHECK (target_type IN ('task', 'project', 'page')),
  target_id TEXT NOT NULL,
  body TEXT NOT NULL,
  author_id TEXT NOT NULL REFERENCES actors (id),
  created_at TEXT NOT NULL,
  edited_at TEXT,
  archived_at TEXT
) STRICT;
CREATE INDEX comments_target ON comments (target_type, target_id);

CREATE TABLE attachment_links (
  attachment_id TEXT NOT NULL REFERENCES attachments (id),
  target_type TEXT NOT NULL CHECK (target_type IN ('document', 'comment', 'icon', 'icon_auto')),
  target_id TEXT NOT NULL,
  PRIMARY KEY (target_type, target_id, attachment_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX attachment_links_attachment ON attachment_links (attachment_id);

CREATE TABLE events (
  id TEXT PRIMARY KEY,
  seq INTEGER NOT NULL UNIQUE,
  at TEXT NOT NULL,
  actor_id TEXT NOT NULL REFERENCES actors (id),
  space_id TEXT REFERENCES spaces (id),
  project_id TEXT REFERENCES projects (id),
  task_id TEXT REFERENCES tasks (id),
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  op TEXT NOT NULL,
  changes TEXT NOT NULL DEFAULT '{}',
  cause TEXT
) STRICT;
CREATE INDEX events_project ON events (project_id, seq);
CREATE INDEX events_task ON events (task_id, seq);

CREATE TABLE mutations (
  token_id TEXT NOT NULL REFERENCES tokens (id),
  key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  response TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (token_id, key)
) STRICT, WITHOUT ROWID;

CREATE TABLE activity_signals (
  id TEXT PRIMARY KEY,
  repo_id TEXT NOT NULL REFERENCES project_repos (id),
  project_id TEXT NOT NULL REFERENCES projects (id),
  task_id TEXT REFERENCES tasks (id),
  sha TEXT NOT NULL,
  title TEXT NOT NULL,
  at TEXT NOT NULL,
  seen_at TEXT NOT NULL,
  UNIQUE (project_id, sha)
) STRICT;
CREATE INDEX activity_signals_project ON activity_signals (project_id, at);
CREATE INDEX activity_signals_task ON activity_signals (task_id, at);

CREATE TABLE collector_heartbeats (
  machine TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  repos INTEGER NOT NULL
) STRICT;

CREATE TABLE read_marks (
  actor_id TEXT NOT NULL REFERENCES actors (id),
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (actor_id, entity_type, entity_id)
) STRICT, WITHOUT ROWID;

CREATE TABLE push_devices (
  id TEXT PRIMARY KEY,
  token_id TEXT NOT NULL REFERENCES tokens (id),
  platform TEXT NOT NULL,
  address TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;

CREATE VIRTUAL TABLE search_index USING fts5 (
  entity_type UNINDEXED,
  entity_id UNINDEXED,
  project_id UNINDEXED,
  task_id UNINDEXED,
  title,
  body,
  tokenize = 'unicode61 remove_diacritics 2'
);
