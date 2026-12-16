import { blob, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import type { ActorKind, AttachmentKind, BoardEvent, CommentTarget, ProjectStatus, StatusCategory } from '@task-board/core';

/** Mirrors `migrations/`. A test compares both, column by column. */

export const meta = sqliteTable(
  'meta',
  {
    key: text().primaryKey(),
    value: text().notNull(),
  },
);

export const actors = sqliteTable(
  'actors',
  {
    id: text().primaryKey(),
    kind: text().$type<ActorKind>().notNull(),
    name: text().notNull(),
    created_at: text().notNull(),
  },
);

export const tokens = sqliteTable(
  'tokens',
  {
    id: text().primaryKey(),
    actor_id: text().notNull(),
    kind: text().$type<'device' | 'agent' | 'integration'>().notNull(),
    name: text().notNull(),
    hash: text().notNull(),
    hint: text().notNull(),
    created_by_id: text().notNull(),
    created_at: text().notNull(),
    expires_at: text(),
    revoked_at: text(),
    last_used_at: text(),
  },
);

export const pairingCodes = sqliteTable(
  'pairing_codes',
  {
    id: text().primaryKey(),
    hash: text().notNull(),
    attempts: integer().notNull().default(0),
    created_at: text().notNull(),
    expires_at: text().notNull(),
    used_at: text(),
  },
);

export const spaces = sqliteTable(
  'spaces',
  {
    id: text().primaryKey(),
    slug: text().notNull(),
    name: text().notNull(),
    position: text().notNull(),
    agents_can_read: integer({ mode: 'boolean' }).notNull().default(true),
    export_enabled: integer({ mode: 'boolean' }).notNull().default(true),
    push_details: integer({ mode: 'boolean' }).notNull().default(true),
    find_icons: integer({ mode: 'boolean' }).notNull().default(true),
    version: integer().notNull().default(1),
    archived_at: text(),
    outside_work: integer({ mode: 'boolean' }).notNull().default(false),
  },
);

export const connections = sqliteTable(
  'connections',
  {
    id: text().primaryKey(),
    space_id: text().notNull(),
    kind: text().notNull(),
    name: text().notNull(),
    config: text({ mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
    secret_ref: text(),
    status: text().notNull().default('off'),
    cursor: text(),
    expires_at: text(),
    created_at: text().notNull(),
  },
);

export const attachments = sqliteTable(
  'attachments',
  {
    id: text().primaryKey(),
    space_id: text().notNull(),
    sha256: text().notNull(),
    kind: text().$type<AttachmentKind>().notNull(),
    mime: text().notNull(),
    size: integer().notNull(),
    name: text().notNull(),
    alt: text().notNull().default(''),
    width: integer(),
    height: integer(),
    duration_ms: integer(),
    cover_attachment_id: text(),
    validator_version: integer(),
    has_scripts: integer({ mode: 'boolean' }).notNull().default(false),
    author_id: text().notNull(),
    created_at: text().notNull(),
  },
);

export const projects = sqliteTable(
  'projects',
  {
    id: text().primaryKey(),
    space_id: text().notNull(),
    key: text().notNull(),
    name: text().notNull(),
    summary: text().notNull().default(''),
    audience: text().notNull().default(''),
    goal: text().notNull().default(''),
    status: text().$type<ProjectStatus>().notNull().default('active'),
    position: text().notNull(),
    resume_note: text(),
    resume_note_at: text(),
    resume_note_author_id: text(),
    icon_attachment_id: text(),
    icon_emoji: text(),
    icon_auto_attachment_id: text(),
    task_counter: integer().notNull().default(0),
    origin: text().notNull().default('local'),
    connection_id: text(),
    external_id: text(),
    version: integer().notNull().default(1),
    created_by_id: text().notNull(),
    created_at: text().notNull(),
    updated_at: text().notNull(),
    archived_at: text(),
    is_inbox: integer({ mode: 'boolean' }).notNull().default(false),
  },
);

export const projectKeyAliases = sqliteTable(
  'project_key_aliases',
  {
    key: text().primaryKey(),
    project_id: text().notNull(),
    created_at: text().notNull(),
  },
);

export const projectRepos = sqliteTable(
  'project_repos',
  {
    id: text().primaryKey(),
    project_id: text().notNull(),
    machine: text().notNull(),
    path: text().notNull(),
    remote: text(),
    created_at: text().notNull(),
    archived_at: text(),
  },
);

export const documents = sqliteTable(
  'documents',
  {
    id: text().primaryKey(),
    project_id: text().notNull(),
    owner_type: text().$type<'page' | 'task'>().notNull(),
    owner_id: text().notNull(),
    body: text().notNull(),
    version: integer().notNull(),
    dialect: integer().notNull(),
    locked: integer({ mode: 'boolean' }).notNull().default(false),
    updated_by_id: text().notNull(),
    updated_at: text().notNull(),
  },
);

export const documentVersions = sqliteTable(
  'document_versions',
  {
    id: text().primaryKey(),
    document_id: text().notNull(),
    number: integer(),
    state: text().$type<'saved' | 'conflict'>().notNull(),
    body: text().notNull(),
    base_version: integer(),
    session_id: text(),
    author_id: text().notNull(),
    created_at: text().notNull(),
  },
);

export const pages = sqliteTable(
  'pages',
  {
    id: text().primaryKey(),
    project_id: text().notNull(),
    document_id: text().notNull(),
    title: text().notNull(),
    position: text().notNull(),
    is_home: integer({ mode: 'boolean' }).notNull().default(false),
    version: integer().notNull().default(1),
    created_at: text().notNull(),
    updated_at: text().notNull(),
    archived_at: text(),
  },
);

export const statuses = sqliteTable(
  'statuses',
  {
    id: text().primaryKey(),
    name: text().notNull(),
    category: text().$type<StatusCategory>().notNull(),
    position: text().notNull(),
  },
);

export const tasks = sqliteTable(
  'tasks',
  {
    id: text().primaryKey(),
    project_id: text().notNull(),
    number: integer().notNull(),
    key: text().notNull(),
    title: text().notNull(),
    document_id: text().notNull(),
    parent_id: text(),
    sub_position: text(),
    status_id: text().notNull(),
    position: text().notNull(),
    due_date: text(),
    for_launch: integer({ mode: 'boolean' }).notNull().default(false),
    assignee_id: text(),
    resume_note: text(),
    resume_note_at: text(),
    resume_note_author_id: text(),
    blocked_at: text(),
    blocked_reason: text(),
    blocked_by_task_id: text(),
    blocked_author_id: text(),
    unblocked_at: text(),
    unblocked_by_task_id: text(),
    evidence: text(),
    started_at: text(),
    closed_at: text(),
    closed_by_id: text(),
    origin: text().notNull().default('local'),
    connection_id: text(),
    external_id: text(),
    external_url: text(),
    external_parent_key: text(),
    external_updated_at: text(),
    version: integer().notNull().default(1),
    created_by_id: text().notNull(),
    created_at: text().notNull(),
    updated_at: text().notNull(),
    archived_at: text(),
    archive_batch_id: text(),
  },
);

export const taskKeyAliases = sqliteTable(
  'task_key_aliases',
  {
    key: text().primaryKey(),
    task_id: text().notNull(),
    created_at: text().notNull(),
  },
);

export const labels = sqliteTable(
  'labels',
  {
    id: text().primaryKey(),
    name: text().notNull(),
    icon: text(),
    color: text(),
    created_at: text().notNull(),
  },
);

export const taskLabels = sqliteTable(
  'task_labels',
  {
    task_id: text().notNull(),
    label_id: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.task_id, t.label_id] })],
);

export const comments = sqliteTable(
  'comments',
  {
    id: text().primaryKey(),
    target_type: text().$type<CommentTarget>().notNull(),
    target_id: text().notNull(),
    body: text().notNull(),
    author_id: text().notNull(),
    created_at: text().notNull(),
    edited_at: text(),
    archived_at: text(),
  },
);

export const attachmentLinks = sqliteTable(
  'attachment_links',
  {
    attachment_id: text().notNull(),
    target_type: text().$type<'document' | 'comment' | 'icon' | 'icon_auto'>().notNull(),
    target_id: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.target_type, t.target_id, t.attachment_id] })],
);

export const events = sqliteTable(
  'events',
  {
    id: text().primaryKey(),
    seq: integer().notNull(),
    at: text().notNull(),
    actor_id: text().notNull(),
    space_id: text(),
    project_id: text(),
    task_id: text(),
    entity_type: text().notNull(),
    entity_id: text().notNull(),
    op: text().notNull(),
    changes: text({ mode: 'json' }).$type<Record<string, [unknown, unknown]>>().notNull().default({}),
    cause: text({ mode: 'json' }).$type<BoardEvent['cause']>(),
  },
);

export const mutations = sqliteTable(
  'mutations',
  {
    token_id: text().notNull(),
    key: text().notNull(),
    request_hash: text().notNull(),
    response: text({ mode: 'json' }).$type<unknown>(),
    created_at: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.token_id, t.key] })],
);

export const activitySignals = sqliteTable(
  'activity_signals',
  {
    id: text().primaryKey(),
    repo_id: text().notNull(),
    project_id: text().notNull(),
    task_id: text(),
    sha: text().notNull(),
    title: text().notNull(),
    at: text().notNull(),
    seen_at: text().notNull(),
  },
);

export const collectorHeartbeats = sqliteTable(
  'collector_heartbeats',
  {
    machine: text().primaryKey(),
    at: text().notNull(),
    repos: integer().notNull(),
  },
);

export const readMarks = sqliteTable(
  'read_marks',
  {
    actor_id: text().notNull(),
    entity_type: text().notNull(),
    entity_id: text().notNull(),
    seq: integer().notNull(),
    at: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.actor_id, t.entity_type, t.entity_id] })],
);

export const pushDevices = sqliteTable(
  'push_devices',
  {
    id: text().primaryKey(),
    token_id: text().notNull(),
    platform: text().notNull(),
    address: text().notNull(),
    created_at: text().notNull(),
  },
);

export const searchMisses = sqliteTable(
  'search_misses',
  {
    id: integer().primaryKey(),
    text: text().notNull(),
    origin: text().$type<'app' | 'bb'>().notNull(),
    at: text().notNull(),
  },
);

export const vectors = sqliteTable(
  'vectors',
  {
    entity_type: text().$type<'task' | 'project' | 'page'>().notNull(),
    entity_id: text().notNull(),
    model: text().notNull(),
    hash: text().notNull(),
    vector: blob().$type<Uint8Array>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.entity_type, t.entity_id] })],
);
