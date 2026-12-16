import {
  BoardError, isOpen, launchCounts, leftState,
  type CommitSignal, type Label, type LaunchView, type LeftState, type ResumeNote, type Task, type TaskBlock, type TaskDetail, type TaskRef,
} from '@task-board/core';
import { and, asc, count, desc, eq, gt, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { listAttachmentsOf } from './attachments.ts';
import { listComments } from './comments.ts';
import { Ctx, getProject, getSpace, notFound, type TaskRow } from './context.ts';
import { documentDto, getDocument } from './documents.ts';
import * as s from './schema.ts';

/** Accepts the id, the key or any key the task had before. */
export function findTask(c: Ctx, ref: string): TaskRow | null {
  const key = ref.toUpperCase();
  const row =
    c.db.select().from(s.tasks).where(eq(s.tasks.id, ref)).get() ??
    c.db.select().from(s.tasks).where(eq(s.tasks.key, key)).get() ??
    c.db.select({ task: s.tasks }).from(s.taskKeyAliases).innerJoin(s.tasks, eq(s.tasks.id, s.taskKeyAliases.task_id)).where(eq(s.taskKeyAliases.key, key)).get()?.task;
  if (!row) return null;
  const project = c.db.select({ space: s.projects.space_id }).from(s.projects).where(eq(s.projects.id, row.project_id)).get();
  return project && c.canRead(project.space) ? row : null;
}

export function getTask(c: Ctx, ref: string): TaskRow {
  const task = findTask(c, ref);
  if (!task) throw notFound(ref);
  return task;
}

export const noteOf = (c: Ctx, row: { resume_note: string | null; resume_note_at: string | null; resume_note_author_id: string | null }): ResumeNote | null =>
  row.resume_note && row.resume_note_at && row.resume_note_author_id ? { text: row.resume_note, at: row.resume_note_at, author: c.actor(row.resume_note_author_id) } : null;

export const refOf = (c: Ctx, row: TaskRow): TaskRef => ({ id: row.id, key: row.key, title: row.title, category: c.category(row.status_id) });

const groups = <T, K extends string>(rows: T[], key: (row: T) => K): Map<K, T[]> => Map.groupBy(rows, key);

export function taskDtos(c: Ctx, rows: TaskRow[]): Task[] {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const projects = new Map(c.db.select().from(s.projects).where(inArray(s.projects.id, [...new Set(rows.map((r) => r.project_id))])).all().map((p) => [p.id, p]));
  const related = new Map(
    c.db.select({ task: s.tasks, space: s.projects.space_id, archived: s.projects.archived_at }).from(s.tasks).innerJoin(s.projects, eq(s.projects.id, s.tasks.project_id))
      .where(inArray(s.tasks.id, [...new Set(rows.flatMap((r) => [r.parent_id, r.blocked_by_task_id, r.unblocked_by_task_id].filter((x) => x !== null)))])).all()
      .map((r) => [r.task.id, r]),
  );
  const labels = groups(
    c.db.select({ taskId: s.taskLabels.task_id, label: s.labels }).from(s.taskLabels).innerJoin(s.labels, eq(s.labels.id, s.taskLabels.label_id)).where(inArray(s.taskLabels.task_id, ids)).orderBy(asc(s.labels.name)).all(),
    (r) => r.taskId,
  );
  const subtasks = groups(
    c.db.select({ parent: s.tasks.parent_id, status: s.tasks.status_id }).from(s.tasks).where(and(inArray(s.tasks.parent_id, ids), isNull(s.tasks.archived_at))).all(),
    (r) => r.parent!,
  );
  const comments = new Map(
    c.db.select({ id: s.comments.target_id, n: count() }).from(s.comments)
      .where(and(eq(s.comments.target_type, 'task'), inArray(s.comments.target_id, ids), isNull(s.comments.archived_at))).groupBy(s.comments.target_id).all()
      .map((r) => [r.id, r.n]),
  );
  const former = groups(c.db.select().from(s.taskKeyAliases).where(inArray(s.taskKeyAliases.task_id, ids)).all(), (r) => r.task_id);
  const documentIds = rows.map((r) => r.document_id);
  const attachments = new Map(
    c.db.select({ id: s.attachmentLinks.target_id, n: count() }).from(s.attachmentLinks)
      .where(and(eq(s.attachmentLinks.target_type, 'document'), inArray(s.attachmentLinks.target_id, documentIds))).groupBy(s.attachmentLinks.target_id).all()
      .map((r) => [r.id, r.n]),
  );
  const described = new Set(
    c.db.select({ id: s.documents.id }).from(s.documents).where(and(inArray(s.documents.id, documentIds), sql`${s.documents.body} <> ''`)).all().map((r) => r.id),
  );

  return rows.map((row) => {
    const parent = row.parent_id ? related.get(row.parent_id)! : null;
    const unblocker = row.unblocked_by_task_id ? related.get(row.unblocked_by_task_id)! : null;
    const subs = subtasks.get(row.id) ?? [];
    const inCategory = (category: string) => subs.filter((sub) => c.category(sub.status) === category).length;
    return {
      id: row.id,
      key: row.key,
      former_keys: (former.get(row.id) ?? []).map((x) => x.key),
      title: row.title,
      project_id: row.project_id,
      project_key: projects.get(row.project_id)!.key,
      parent: parent && refOf(c, parent.task),
      external_parent_key: row.external_parent_key,
      status_id: row.status_id,
      status: c.statuses.find((x) => x.id === row.status_id)!.name,
      category: c.category(row.status_id),
      position: row.position,
      sub_position: row.sub_position,
      due_date: row.due_date,
      for_launch: row.for_launch,
      assignee: row.assignee_id ? c.actor(row.assignee_id) : null,
      labels: (labels.get(row.id) ?? []).map(({ label }): Label => ({ id: label.id, name: label.name, icon: label.icon, color: label.color })),
      note: noteOf(c, row),
      block: blockOf(c, row, row.blocked_by_task_id ? related.get(row.blocked_by_task_id)! : null),
      unblocked: row.unblocked_at ? { at: row.unblocked_at, by_key: unblocker && c.canRead(unblocker.space) ? unblocker.task.key : null } : null,
      subtasks: { total: subs.length, done: inCategory('done'), canceled: inCategory('canceled') },
      comments: comments.get(row.id) ?? 0,
      attachments: attachments.get(row.document_id) ?? 0,
      document_id: row.document_id,
      has_description: described.has(row.document_id),
      evidence: row.evidence,
      origin: row.origin,
      external_url: row.external_url,
      started_at: row.started_at,
      closed_at: row.closed_at,
      closed_by: row.closed_by_id ? c.actor(row.closed_by_id) : null,
      created_by: c.actor(row.created_by_id),
      created_at: row.created_at,
      updated_at: row.updated_at,
      archived_at: row.archived_at,
      version: row.version,
    };
  });
}

function blockOf(c: Ctx, row: TaskRow, by: { task: TaskRow; space: string; archived: string | null } | null): TaskBlock | null {
  if (!row.blocked_at || !row.blocked_author_id) return null;
  const visible = by && c.canRead(by.space);
  return {
    since: row.blocked_at,
    reason: row.blocked_reason,
    author: c.actor(row.blocked_author_id),
    by: visible ? { id: by.task.id, key: by.task.key, title: by.task.title, state: by.task.archived_at || by.archived ? 'archived' : c.category(by.task.status_id) === 'canceled' ? 'canceled' : 'open' } : null,
    by_hidden: Boolean(by && !visible),
  };
}

export const taskDto = (c: Ctx, row: TaskRow): Task => taskDtos(c, [row])[0]!;

export interface TaskQuery {
  project?: string | undefined;
  space?: string | undefined;
  status?: string | undefined;
  include_subtasks?: boolean | undefined;
  archived?: boolean | undefined;
  launch?: boolean | undefined;
  blocked?: boolean | undefined;
  /** Without a space or a project, only the work: no space kept outside it. */
  work?: boolean | undefined;
}

/** The readable spaces that hold work, not the ones kept outside it. */
export const workSpaces = (c: Ctx): string[] => c.spaces.filter((space) => !space.outside_work && c.canRead(space.id)).map((space) => space.id);

export function listTasks(c: Ctx, query: TaskQuery = {}): Task[] {
  const filters = [query.archived ? isNotNull(s.tasks.archived_at) : isNull(s.tasks.archived_at), isNull(s.projects.archived_at), inArray(s.projects.space_id, c.readable)];
  if (query.project) filters.push(inArray(s.tasks.project_id, query.project.split(',').map((ref) => getProject(c, ref.trim()).id)));
  if (query.space) filters.push(eq(s.projects.space_id, getSpace(c, query.space).id));
  if (query.status) filters.push(inArray(s.tasks.status_id, query.status.split(',').map((ref) => c.status(ref.trim()).id)));
  if (!query.include_subtasks && !query.archived) filters.push(isNull(s.tasks.parent_id));
  if (query.launch) filters.push(eq(s.tasks.for_launch, true));
  if (query.blocked) filters.push(isNotNull(s.tasks.blocked_at));
  if (query.work && !query.space && !query.project) filters.push(inArray(s.projects.space_id, workSpaces(c)));
  const rows = c.db.select({ task: s.tasks }).from(s.tasks)
    .innerJoin(s.projects, eq(s.projects.id, s.tasks.project_id))
    .innerJoin(s.statuses, eq(s.statuses.id, s.tasks.status_id))
    .where(and(...filters)).orderBy(asc(s.statuses.position), asc(s.tasks.position), asc(s.tasks.id)).all();
  return taskDtos(c, rows.map((r) => r.task));
}

/** Every marked task, also the canceled ones: what left the launch stays in sight. */
export function launchView(c: Ctx, projectRef: string): LaunchView {
  const project = getProject(c, projectRef);
  const rows = c.db.select().from(s.tasks).where(and(eq(s.tasks.project_id, project.id), eq(s.tasks.for_launch, true), isNull(s.tasks.archived_at))).orderBy(asc(s.tasks.position)).all();
  const tasks = taskDtos(c, rows);
  const marked = new Set(tasks.map((task) => task.id));
  const order = { doing: 0, todo: 1, backlog: 2, done: 3, canceled: 4 };
  const items = tasks
    .filter((task) => !task.parent || !marked.has(task.parent.id))
    .map((task) => ({ ...task, children: tasks.filter((child) => child.parent?.id === task.id) }))
    .sort((a, b) => order[a.category] - order[b.category]);
  return { project_id: project.id, ...launchCounts(items), items };
}

export const signalDto = (c: Ctx, row: typeof s.activitySignals.$inferSelect): CommitSignal => {
  const task = row.task_id ? c.db.select({ key: s.tasks.key }).from(s.tasks).where(eq(s.tasks.id, row.task_id)).get() : null;
  return { sha: row.sha, title: row.title, at: row.at, task_key: task?.key ?? null };
};

/** Setting a project up (its name, folders or icon) is not work on it, so it never counts as its last movement. */
export const isWork = sql`${s.events.entity_type} NOT IN ('activity', 'repo') AND (${s.events.entity_type} <> 'project' OR ${s.events.op} = 'noted')
  AND NOT (${s.events.entity_type} = 'page' AND ${s.events.op} = 'created' AND ${s.events.entity_id} IN (SELECT id FROM pages WHERE is_home))`;

/** Compares the note with what was observed for the same task or project. */
export function leftOf(c: Ctx, scope: { taskId: string } | { projectId: string }, note: ResumeNote | null): LeftState {
  const mine = 'taskId' in scope ? eq(s.activitySignals.task_id, scope.taskId) : eq(s.activitySignals.project_id, scope.projectId);
  const last = c.db.select().from(s.activitySignals).where(mine).orderBy(desc(s.activitySignals.at)).limit(1).get();
  const after = note ? c.db.select({ n: count() }).from(s.activitySignals).where(and(mine, gt(s.activitySignals.at, note.at))).get()!.n : 0;
  const change = note ? null : c.db.select({ at: s.events.at, title: s.tasks.title }).from(s.events).leftJoin(s.tasks, eq(s.tasks.id, s.events.task_id))
    .where(and(isWork, 'taskId' in scope ? eq(s.events.task_id, scope.taskId) : eq(s.events.project_id, scope.projectId))).orderBy(desc(s.events.at), desc(s.events.seq)).limit(1).get();
  return leftState({ note, commitsAfter: after, lastCommit: last ? signalDto(c, last) : null, lastChange: change ?? null });
}

export function subtaskRows(c: Ctx, parentId: string, withArchived = false): TaskRow[] {
  return c.db.select().from(s.tasks).where(and(eq(s.tasks.parent_id, parentId), withArchived ? undefined : isNull(s.tasks.archived_at))).orderBy(asc(s.tasks.sub_position), asc(s.tasks.id)).all();
}

export const openSubtasks = (c: Ctx, parentId: string): TaskRow[] => subtaskRows(c, parentId).filter((row) => isOpen(c.category(row.status_id)));

/** Everything needed to continue a task in one answer. */
export function taskDetail(c: Ctx, ref: string, machine?: string): TaskDetail {
  const row = getTask(c, ref);
  const task = taskDto(c, row);
  const project = getProject(c, row.project_id);
  const repos = c.db.select().from(s.projectRepos).where(and(eq(s.projectRepos.project_id, project.id), isNull(s.projectRepos.archived_at), machine ? eq(s.projectRepos.machine, machine) : undefined)).all();
  const commits = c.db.select().from(s.activitySignals).where(eq(s.activitySignals.task_id, row.id)).orderBy(desc(s.activitySignals.at)).limit(10).all();
  return {
    task,
    space: c.spaces.find((space) => space.id === project.space_id)!.name,
    left: leftOf(c, { taskId: row.id }, task.note),
    description: documentDto(c, getDocument(c, row.document_id)),
    subtasks: taskDtos(c, subtaskRows(c, row.id)),
    comments: listComments(c, 'task', row.id),
    attachments: listAttachmentsOf(c, row),
    repos: repos.map(({ archived_at: _, ...repo }) => repo),
    commits: commits.map((commit) => signalDto(c, commit)),
  };
}

export function requireTaskProjectOpen(c: Ctx, task: TaskRow): void {
  if (task.archived_at) throw new BoardError('archived', { key: task.key });
  const project = getProject(c, task.project_id);
  if (project.archived_at) throw new BoardError('archived', { key: project.key });
}
