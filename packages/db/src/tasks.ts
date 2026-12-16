import { BoardError, dayOf, isOpen, LIMITS, newId, parseDue, ORIGINS, plainText, positionBetween, requiredText, t, type BoardEvent, type Input, type MovedTasks, type Origin, type DueHint, type Status, type Task } from '@task-board/core';
import { and, asc, desc, eq, gt, inArray, isNotNull, like, lt, sql, type SQL } from 'drizzle-orm';
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core';
import { moveAttachments } from './attachments.ts';
import { Ctx, diff, getProject, writableProject, type ProjectRow, type TaskRow } from './context.ts';
import { createDocument, getDocument, indexDocument } from './documents.ts';
import { ensureLabels } from './labels.ts';
import * as s from './schema.ts';
import { getTask, openSubtasks, requireTaskProjectOpen, subtaskRows, taskDto, taskDtos } from './tasks-read.ts';

type Cause = BoardEvent['cause'];
type Place = { before?: string | undefined; after?: string | undefined };

function writable(c: Ctx, ref: string): TaskRow {
  const task = getTask(c, ref);
  requireTaskProjectOpen(c, task);
  return task;
}

function localOnly(task: TaskRow): void {
  if (task.origin !== 'local') throw new BoardError('external_readonly', { key: task.key });
}

/** A task that was given its date in words says which words it read. */
export type DatedTask = Task & { when?: DueHint };

/** The day of the board: the one of the server's zone at the moment of the change. */
const boardDay = (c: Ctx) => dayOf(new Date(c.now));

/**
 * The date of a change: `due_date` as it comes, `due_text` read in words, or, with `date_in_title`, the words of the
 * title, which then leave it. The hour is not kept: it only says that it had one.
 */
function datedBy(c: Ctx, input: { title?: string | undefined; due_date?: string | null | undefined; due_text?: string | undefined; date_in_title?: boolean | undefined }) {
  if (input.due_text !== undefined && input.due_date !== undefined) throw new BoardError('due_twice');
  if (input.due_text !== undefined) {
    const read = parseDue(input.due_text, boardDay(c));
    if (!read.due_date) throw new BoardError('due_unclear', { text: input.due_text.trim() });
    return { due_date: read.due_date, title: input.title, when: { phrase: read.phrase, has_time: read.has_time } };
  }
  if (input.date_in_title && input.due_date === undefined && input.title !== undefined) {
    const read = parseDue(input.title, boardDay(c));
    return { due_date: read.due_date, title: read.title, when: { phrase: read.phrase, has_time: read.has_time } };
  }
  return { due_date: input.due_date, title: input.title, when: undefined };
}

const withWhen = (task: Task, when: DueHint | undefined): DatedTask => (when ? { ...task, when } : task);

/** What is marked "for launch" leaves the launch only by the hand of the owner, or in plain sight as canceled. */
function guardLaunch(c: Ctx, task: TaskRow): void {
  if (c.caller.owner) return;
  const marked = [task, ...subtaskRows(c, task.id)].find((row) => row.for_launch);
  if (marked) throw new BoardError('launch_owner_only', { key: marked.key });
}

function update(c: Ctx, task: TaskRow, patch: Partial<TaskRow>, op: string, extra: { cause?: Cause; changes?: Record<string, [unknown, unknown]> } = {}): TaskRow {
  const changes = diff(task, patch);
  if (!Object.keys(changes).length) return task;
  const next: TaskRow = { ...task, ...patch, version: task.version + 1, updated_at: c.now };
  c.db.update(s.tasks).set(next).where(eq(s.tasks.id, task.id)).run();
  const project = c.db.select().from(s.projects).where(eq(s.projects.id, next.project_id)).get()!;
  c.emit({ entity: 'task', id: task.id, op, project, taskId: task.id, changes: extra.changes ?? changes, cause: extra.cause });
  return next;
}

/** Every command that writes accepts a note, so it travels with the change. */
function withNote(c: Ctx, task: TaskRow, note: string | null | undefined): TaskRow {
  if (note === undefined) return task;
  const text = note === null ? null : requiredText(t('field.note'), note, LIMITS.note);
  const patch = { resume_note: text, resume_note_at: text && c.now, resume_note_author_id: text && c.caller.actorId };
  // The same words written again are still a fresh note.
  return update(c, task, patch, 'noted', { changes: { note: [task.resume_note, text] } });
}

export const setTaskNote = (c: Ctx, ref: string, note: string | null): Task => taskDto(c, withNote(c, writable(c, ref), note));

/** A key between two real neighbors. Rows that this view hides count too, so two cards never share a place. */
export function placeIn(c: Ctx, table: typeof s.tasks | typeof s.projects | typeof s.pages | typeof s.spaces, column: SQLiteColumn, scope: SQL | undefined, place: { before?: string | undefined; after?: string | undefined } | 'first' | 'last'): string {
  const edge = (order: 'first' | 'last', limit?: SQL) =>
    c.db.select({ value: column }).from(table).where(and(scope, isNotNull(column), limit)).orderBy(order === 'first' ? asc(column) : desc(column)).limit(1).get()?.value as string | undefined ?? null;
  if (place === 'first') return positionBetween(null, edge('first'));
  if (place === 'last') return positionBetween(edge('last'), null);
  if (place.before) return positionBetween(edge('last', lt(column, place.before)), place.before);
  if (place.after) return positionBetween(place.after, edge('first', gt(column, place.after)));
  return positionBetween(null, edge('first'));
}

function columnPlace(c: Ctx, statusId: string, place: Place | 'last'): string {
  const scope = eq(s.tasks.status_id, statusId);
  if (place === 'last') return placeIn(c, s.tasks, s.tasks.position, scope, 'last');
  const neighbor = (ref: string | undefined) => {
    if (!ref) return undefined;
    const row = getTask(c, ref);
    if (row.status_id !== statusId) throw new BoardError('place_unknown', { key: row.key });
    return row.position;
  };
  return placeIn(c, s.tasks, s.tasks.position, scope, { before: neighbor(place.before), after: neighbor(place.after) });
}

const lastSubPosition = (c: Ctx, parentId: string) => placeIn(c, s.tasks, s.tasks.sub_position, eq(s.tasks.parent_id, parentId), 'last');

/** The only door for a task of this board into a project. What comes from another tool brings its own key and does not pass here. */
function nextKey(c: Ctx, project: ProjectRow): { number: number; key: string } {
  requireLocal(project);
  const row = c.db.update(s.projects).set({ task_counter: sql`${s.projects.task_counter} + 1` }).where(eq(s.projects.id, project.id)).returning({ n: s.projects.task_counter }).get()!;
  return { number: row.n, key: `${project.key}-${row.n}` };
}

function requireLocal(project: ProjectRow): void {
  if (project.origin !== 'local') throw new BoardError('external_project', { name: project.name, tool: ORIGINS[project.origin as Origin] ?? project.origin });
}

/** A key never names two tasks, so it cannot be one that a project here gives. */
function keepFormerKey(c: Ctx, taskId: string, key: string): void {
  const code = key.slice(0, key.lastIndexOf('-'));
  const taken = c.db.select({ key: s.taskKeyAliases.key }).from(s.taskKeyAliases).where(eq(s.taskKeyAliases.key, key)).get();
  if (taken || c.db.select({ id: s.projects.id }).from(s.projects).where(eq(s.projects.key, code)).get() || c.db.select().from(s.projectKeyAliases).where(eq(s.projectKeyAliases.key, code)).get()) throw new BoardError('duplicate', { what: key });
  c.db.insert(s.taskKeyAliases).values({ key, task_id: taskId, created_at: c.now }).run();
}

function parentFor(c: Ctx, ref: string): TaskRow {
  const parent = writable(c, ref);
  if (parent.parent_id) throw new BoardError('subtask_depth');
  return parent;
}

export function createTask(c: Ctx, raw: Input<'createTask'>): DatedTask {
  const dated = datedBy(c, raw);
  const input = { ...raw, title: dated.title ?? raw.title, due_date: dated.due_date };
  const parent = input.parent ? parentFor(c, input.parent) : null;
  if (!parent && !input.project) throw new BoardError('invalid', { path: 'project', message: 'project | parent' });
  const project = writableProject(c, input.project ?? parent!.project_id);
  if (parent && parent.project_id !== project.id) throw new BoardError('other_project');
  const id = input.id ?? newId();
  if (c.db.select({ id: s.tasks.id }).from(s.tasks).where(eq(s.tasks.id, id)).get()) throw new BoardError('duplicate', { what: id });
  const title = requiredText(t('field.title'), input.title, LIMITS.title);
  const status = c.status(input.status ?? 'todo');
  const document = createDocument(c, { project, ownerType: 'task', ownerId: id, title, body: input.description ?? '' });
  const closed = !isOpen(status.category);
  const row: TaskRow = {
    id,
    project_id: project.id,
    ...nextKey(c, project),
    title,
    document_id: document.id,
    parent_id: parent?.id ?? null,
    sub_position: parent ? lastSubPosition(c, parent.id) : null,
    status_id: status.id,
    position: columnPlace(c, status.id, input.first ? {} : 'last'),
    due_date: input.due_date ?? null,
    for_launch: input.for_launch ?? false,
    assignee_id: null,
    resume_note: null,
    resume_note_at: null,
    resume_note_author_id: null,
    blocked_at: null,
    blocked_reason: null,
    blocked_by_task_id: null,
    blocked_author_id: null,
    unblocked_at: null,
    unblocked_by_task_id: null,
    evidence: null,
    started_at: status.category === 'doing' ? c.now : null,
    closed_at: closed ? c.now : null,
    closed_by_id: closed ? c.caller.actorId : null,
    origin: 'local',
    connection_id: null,
    external_id: null,
    external_url: null,
    external_parent_key: null,
    external_updated_at: null,
    version: 1,
    created_by_id: c.caller.actorId,
    created_at: c.now,
    updated_at: c.now,
    archived_at: null,
    archive_batch_id: null,
  };
  c.db.insert(s.tasks).values(row).run();
  if (input.labels) ensureLabels(c, row.id, input.labels);
  if (input.former_keys?.length) c.requireOwner();
  for (const key of input.former_keys ?? []) keepFormerKey(c, id, key);
  c.emit({ entity: 'task', id, op: 'created', project, taskId: id, changes: { key: [null, row.key], title: [null, title] } });
  return withWhen(taskDto(c, withNote(c, row, input.note)), dated.when);
}

export function patchTask(c: Ctx, ref: string, raw: Input<'patchTask'>): DatedTask {
  const dated = datedBy(c, raw);
  const input = { ...raw, due_date: dated.due_date };
  const task = writable(c, ref);
  if (input.title !== undefined || input.due_date !== undefined) localOnly(task);
  if (input.for_launch === false && task.for_launch && !c.caller.owner) throw new BoardError('launch_owner_only', { key: task.key });
  const patch: Partial<TaskRow> = {
    ...(input.title !== undefined && { title: requiredText(t('field.title'), input.title, LIMITS.title) }),
    ...(input.due_date !== undefined && { due_date: input.due_date }),
    ...(input.for_launch !== undefined && { for_launch: input.for_launch }),
    ...(input.assignee_id !== undefined && { assignee_id: input.assignee_id && c.actor(input.assignee_id).id }),
    ...(input.evidence !== undefined && { evidence: evidenceOf(input.evidence) }),
  };
  let next = update(c, task, patch, 'updated');
  if (patch.title) indexDocument(c, getDocument(c, task.document_id), next.title);
  if (input.labels) {
    const before = ensureLabels(c, task.id, input.labels);
    if (before) next = update(c, next, { updated_at: c.now }, 'updated', { changes: { labels: before } });
  }
  return withWhen(taskDto(c, withNote(c, next, input.note)), dated.when);
}

const evidenceOf = (text: string | null | undefined): string | null => (text ? plainText(t('field.evidence'), text, LIMITS.evidence) || null : null);

interface Move {
  place?: Place;
  open_subtasks?: 'done' | 'cancel' | undefined;
  evidence?: string | undefined;
  cause?: Cause;
  assign?: boolean;
}

/** The only function that changes a status, so closing, reopening and lifting blocks follow one set of rules. */
function setStatus(c: Ctx, task: TaskRow, status: Status, move: Move = {}): TaskRow {
  const before = c.category(task.status_id);
  const closing = !isOpen(status.category);
  const changesStatus = status.id !== task.status_id;

  if (closing) {
    const open = openSubtasks(c, task.id);
    if (open.length && !move.open_subtasks) {
      throw new BoardError(
        'open_subtasks',
        { key: task.key, n: open.length, list: open.map((row) => row.key).join(', ') },
        { subtasks: open.map((row) => ({ key: row.key, title: row.title })) },
      );
    }
    const end = c.status(move.open_subtasks === 'done' ? 'done' : 'canceled');
    for (const sub of open) setStatus(c, sub, end, { cause: { type: 'parent_closed', id: task.id, key: task.key } });
    // A subtask that just finished can have lifted the block of its own parent.
    task = getTask(c, task.id);
  }

  const patch: Partial<TaskRow> = {
    ...((changesStatus || move.place) && { status_id: status.id, position: columnPlace(c, status.id, move.place ?? {}) }),
    ...(move.evidence !== undefined && { evidence: evidenceOf(move.evidence) }),
    ...(move.assign && !task.assignee_id && { assignee_id: c.caller.actorId }),
  };
  if (changesStatus) {
    Object.assign(patch, { unblocked_at: null, unblocked_by_task_id: null });
    if (status.category === 'doing') patch.started_at = task.started_at ?? c.now;
    if (closing) {
      Object.assign(patch, { closed_at: c.now, closed_by_id: c.caller.actorId, blocked_at: null, blocked_reason: null, blocked_by_task_id: null, blocked_author_id: null });
    } else {
      Object.assign(patch, { closed_at: null, closed_by_id: null });
    }
  }
  const { status_id: _, ...changes } = diff(task, patch);
  if (changesStatus) changes.status = [before, status.category];
  const next = update(c, task, patch, changesStatus ? 'moved' : 'updated', { changes, cause: move.cause });
  if (status.category === 'done' && before !== 'done') liftBlocks(c, next);
  return next;
}

function liftBlocks(c: Ctx, finished: TaskRow): void {
  for (const row of c.db.select().from(s.tasks).where(and(eq(s.tasks.blocked_by_task_id, finished.id), isNotNull(s.tasks.blocked_at))).all()) {
    update(c, row, { blocked_at: null, blocked_reason: null, blocked_by_task_id: null, blocked_author_id: null, unblocked_at: c.now, unblocked_by_task_id: finished.id }, 'unblocked', {
      changes: { block: [row.blocked_reason, null] },
      cause: { type: 'task_done', id: finished.id, key: finished.key },
    });
  }
}

export function moveTask(c: Ctx, ref: string, input: Input<'moveTask'>): Task {
  const task = writable(c, ref);
  localOnly(task);
  const place = input.before || input.after ? { before: input.before, after: input.after } : undefined;
  return taskDto(c, withNote(c, setStatus(c, task, c.status(input.status), { ...(place && { place }), open_subtasks: input.open_subtasks, evidence: input.evidence }), input.note));
}

export function startTask(c: Ctx, ref: string, input: Input<'startTask'>): Task {
  const task = writable(c, ref);
  localOnly(task);
  return taskDto(c, withNote(c, setStatus(c, task, c.status('doing'), { assign: true }), input.note));
}

export function closeTask(c: Ctx, ref: string, category: 'done' | 'canceled', input: Input<'closeTask'>): Task {
  const task = writable(c, ref);
  localOnly(task);
  return taskDto(c, withNote(c, setStatus(c, task, c.status(category), input), input.note));
}

export function blockTask(c: Ctx, ref: string, input: Input<'blockTask'>): Task {
  const task = writable(c, ref);
  if (!isOpen(c.category(task.status_id))) throw new BoardError('task_closed', { key: task.key });
  const reason = input.reason ? plainText(t('field.reason'), input.reason, LIMITS.blockReason) : '';
  const by = input.by ? getTask(c, input.by) : null;
  if (!reason && !by) throw new BoardError('block_empty');
  if (by) {
    if (by.archived_at || getProject(c, by.project_id).archived_at || !isOpen(c.category(by.status_id))) throw new BoardError('block_closed', { key: by.key });
    for (let link: TaskRow | undefined = by; link; link = link.blocked_by_task_id ? c.db.select().from(s.tasks).where(eq(s.tasks.id, link.blocked_by_task_id)).get() : undefined) {
      if (link.id === task.id) throw new BoardError('block_cycle', { key: by.key });
    }
  }
  const next = update(
    c,
    task,
    { blocked_at: task.blocked_at ?? c.now, blocked_reason: reason || null, blocked_by_task_id: by?.id ?? null, blocked_author_id: c.caller.actorId, unblocked_at: null, unblocked_by_task_id: null },
    'blocked',
    { changes: { block: [task.blocked_reason, reason || null] }, cause: by && { type: 'task', id: by.id, key: by.key } },
  );
  return taskDto(c, withNote(c, next, input.note));
}

export function unblockTask(c: Ctx, ref: string, input: Input<'noteOnly'>): Task {
  const task = writable(c, ref);
  const next = update(c, task, { blocked_at: null, blocked_reason: null, blocked_by_task_id: null, blocked_author_id: null, ...(task.blocked_at && { unblocked_at: c.now, unblocked_by_task_id: null }) }, 'unblocked', {
    changes: { block: [task.blocked_reason, null] },
  });
  return taskDto(c, withNote(c, next, input.note));
}

export function convertTask(c: Ctx, ref: string, input: Input<'convertTask'>): Task {
  // A subtask of an archived parent is converted to get it out, so here the archived one is accepted.
  const task = getTask(c, ref);
  writableProject(c, task.project_id);
  localOnly(task);
  const before = task.parent_id ? getTask(c, task.parent_id).key : null;
  let patch: Partial<TaskRow> = { parent_id: null, sub_position: null };
  let after: string | null = null;
  if (input.parent) {
    if (task.archived_at) throw new BoardError('archived', { key: task.key });
    const parent = parentFor(c, input.parent);
    if (parent.project_id !== task.project_id) throw new BoardError('other_project');
    if (parent.id === task.id) throw new BoardError('subtask_depth');
    if (subtaskRows(c, task.id, true).length) throw new BoardError('has_subtasks', { key: task.key });
    if (parent.id === task.parent_id) return taskDto(c, task);
    patch = { parent_id: parent.id, sub_position: lastSubPosition(c, parent.id) };
    after = parent.key;
  }
  return taskDto(c, withNote(c, update(c, task, patch, 'converted', { changes: { parent: [before, after] } }), input.note));
}

export function orderSubtask(c: Ctx, ref: string, place: Input<'orderSubtask'>): Task {
  const task = writable(c, ref);
  if (!task.parent_id) throw new BoardError('not_subtask', { key: task.key });
  const neighbor = (sibling: string | undefined) => {
    if (!sibling) return undefined;
    const row = getTask(c, sibling);
    if (row.parent_id !== task.parent_id) throw new BoardError('place_unknown', { key: row.key });
    return row.sub_position ?? undefined;
  };
  const sub_position = placeIn(c, s.tasks, s.tasks.sub_position, eq(s.tasks.parent_id, task.parent_id), { before: neighbor(place.before), after: neighbor(place.after) });
  return taskDto(c, update(c, task, { sub_position }, 'updated'));
}

/** A task that returns to a project gets back the key it had there, so undoing a move leaves no trace in the key. */
function formerKey(c: Ctx, task: TaskRow, project: ProjectRow): { number: number; key: string } | null {
  requireLocal(project);
  const alias = c.db.select().from(s.taskKeyAliases).where(and(eq(s.taskKeyAliases.task_id, task.id), like(s.taskKeyAliases.key, `${project.key}-%`))).orderBy(desc(s.taskKeyAliases.created_at)).get();
  if (!alias) return null;
  c.db.delete(s.taskKeyAliases).where(eq(s.taskKeyAliases.key, alias.key)).run();
  return { key: alias.key, number: Number(alias.key.slice(project.key.length + 1)) };
}

/** Subtasks go along and everything gets the key of its new project. The old keys keep working. */
function changeProject(c: Ctx, ref: string, project: string): TaskRow {
  const task = writable(c, ref);
  localOnly(task);
  if (task.parent_id) throw new BoardError('subtask_alone', { key: task.key });
  guardLaunch(c, task);
  const from = getProject(c, task.project_id);
  const to = writableProject(c, project);
  if (from.id === to.id) return task;
  const rows = [task, ...subtaskRows(c, task.id, true)];
  if (from.space_id !== to.space_id) {
    const ids = rows.map((row) => row.id);
    const comments = c.db.select({ id: s.comments.id }).from(s.comments).where(and(eq(s.comments.target_type, 'task'), inArray(s.comments.target_id, ids))).all();
    moveAttachments(c, [...rows.map((row) => ({ type: 'document' as const, id: row.document_id })), ...comments.map(({ id }) => ({ type: 'comment' as const, id }))], to.space_id);
  }
  for (const row of rows) {
    const key = formerKey(c, row, to) ?? nextKey(c, to);
    c.db.insert(s.taskKeyAliases).values({ key: row.key, task_id: row.id, created_at: c.now }).run();
    c.db.update(s.documents).set({ project_id: to.id }).where(eq(s.documents.id, row.document_id)).run();
    c.db.update(s.activitySignals).set({ project_id: to.id }).where(and(eq(s.activitySignals.task_id, row.id), sql`${s.activitySignals.sha} NOT IN (SELECT sha FROM activity_signals WHERE project_id = ${to.id})`)).run();
    c.db.run(sql`UPDATE search_index SET project_id = ${to.id} WHERE task_id = ${row.id}`);
    update(c, row, { project_id: to.id, ...key }, 'project_changed', { changes: { key: [row.key, key.key], project_id: [from.id, to.id] }, ...(row.id !== task.id && { cause: { type: 'parent_moved', id: task.id } }) });
  }
  return getTask(c, task.id);
}

export const moveToProject = (c: Ctx, ref: string, input: Input<'moveToProject'>): Task => taskDto(c, withNote(c, changeProject(c, ref, input.project), input.note));

/** Several at once. A subtask goes with its task, so it is skipped when its task is also here. */
export function moveTasks(c: Ctx, { items }: Input<'moveTasks'>): MovedTasks {
  const asked = new Map(items.map((item) => [getTask(c, item.task).id, item.project]));
  let subtasks = 0;
  const moved: TaskRow[] = [];
  for (const [id, project] of asked) {
    const task = getTask(c, id);
    if (task.parent_id && asked.has(task.parent_id)) continue;
    const now = changeProject(c, id, project);
    if (now.project_id === task.project_id) continue;
    moved.push(now);
    subtasks += subtaskRows(c, id).length;
  }
  return { tasks: taskDtos(c, moved), subtasks };
}

/** The numbers stay, and every key the tasks had keeps opening them. */
export function rekeyTasks(c: Ctx, project: ProjectRow): void {
  for (const row of c.db.select().from(s.tasks).where(and(eq(s.tasks.project_id, project.id), eq(s.tasks.origin, 'local'))).all()) {
    const key = `${project.key}-${row.number}`;
    c.db.delete(s.taskKeyAliases).where(and(eq(s.taskKeyAliases.key, key), eq(s.taskKeyAliases.task_id, row.id))).run();
    c.db.insert(s.taskKeyAliases).values({ key: row.key, task_id: row.id, created_at: c.now }).run();
    // A new name is not work on the task, so its date stays.
    c.db.update(s.tasks).set({ key, version: row.version + 1 }).where(eq(s.tasks.id, row.id)).run();
  }
}

export function archiveTask(c: Ctx, ref: string, input: Input<'noteOnly'>): Task {
  let task = writable(c, ref);
  guardLaunch(c, task);
  task = withNote(c, task, input.note);
  const batch = newId();
  for (const sub of subtaskRows(c, task.id)) update(c, sub, { archived_at: c.now, archive_batch_id: batch }, 'archived', { cause: { type: 'parent_archived', id: task.id, key: task.key } });
  return taskDto(c, update(c, task, { archived_at: c.now, archive_batch_id: batch }, 'archived'));
}

export function restoreTask(c: Ctx, ref: string): Task {
  const task = getTask(c, ref);
  const project = writableProject(c, task.project_id);
  if (task.origin === 'local') requireLocal(project);
  if (!task.archived_at) return taskDto(c, task);
  const parent = task.parent_id ? getTask(c, task.parent_id) : null;
  if (parent?.archived_at) throw new BoardError('parent_archived', { key: parent.key });
  const together = task.parent_id ? [] : subtaskRows(c, task.id, true).filter((row) => row.archive_batch_id && row.archive_batch_id === task.archive_batch_id);
  for (const sub of together) update(c, sub, { archived_at: null, archive_batch_id: null }, 'restored', { cause: { type: 'parent_restored', id: task.id, key: task.key } });
  return taskDto(c, update(c, task, { archived_at: null, archive_batch_id: null }, 'restored'));
}
