import { BoardError, canonicalMarkdown, markdownText, newId, t, type Comment, type CommentTarget, type Input } from '@task-board/core';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { linkAttachments, targetProject } from './attachments.ts';
import { Ctx, getProject, notFound, type ProjectRow } from './context.ts';
import * as s from './schema.ts';
import { index, unindex } from './search.ts';
import { getTask } from './tasks-read.ts';

type Row = typeof s.comments.$inferSelect;

interface Target {
  project: ProjectRow;
  id: string;
  taskId: string | null;
  archivedKey: string | null;
}

function targetOf(c: Ctx, type: CommentTarget, ref: string): Target {
  if (type !== 'task') return targetProject(c, type, ref);
  const task = getTask(c, ref);
  const project = getProject(c, task.project_id);
  return { project, id: task.id, taskId: task.id, archivedKey: task.archived_at ? task.key : project.archived_at && project.key };
}

const dto = (c: Ctx, { author_id, ...row }: Row): Comment => ({ ...row, author: c.actor(author_id) });

export function listComments(c: Ctx, type: CommentTarget, ref: string): Comment[] {
  const { id } = targetOf(c, type, ref);
  return c.db.select().from(s.comments).where(and(eq(s.comments.target_type, type), eq(s.comments.target_id, id), isNull(s.comments.archived_at)))
    .orderBy(asc(s.comments.created_at), asc(s.comments.id)).all().map((row) => dto(c, row));
}

function store(c: Ctx, target: Target, id: string, input: string): string {
  const { body, attachments } = canonicalMarkdown(input);
  if (!body) throw new BoardError('empty', { field: t('field.body') });
  linkAttachments(c, 'comment', id, attachments, target.project, target.taskId);
  index(c, { type: 'comment', id, projectId: target.project.id, taskId: target.taskId, title: '', body: markdownText(body) });
  return body;
}

export function addComment(c: Ctx, input: Input<'createComment'>): Comment {
  const target = targetOf(c, input.target_type, input.target);
  if (target.archivedKey) throw new BoardError('archived', { key: target.archivedKey });
  const id = input.id ?? newId();
  const row: Row = { id, target_type: input.target_type, target_id: target.id, body: store(c, target, id, input.body), author_id: c.caller.actorId, created_at: c.now, edited_at: null, archived_at: null };
  c.db.insert(s.comments).values(row).run();
  c.emit({ entity: 'comment', id, op: 'created', project: target.project, taskId: target.taskId ?? undefined });
  return dto(c, row);
}

function ownComment(c: Ctx, id: string): { row: Row; target: Target } {
  const row = c.db.select().from(s.comments).where(eq(s.comments.id, id)).get();
  if (!row || row.archived_at) throw notFound(id);
  const target = targetOf(c, row.target_type, row.target_id);
  if (target.archivedKey) throw new BoardError('archived', { key: target.archivedKey });
  return { row, target };
}

export function editComment(c: Ctx, id: string, body: string): Comment {
  const { row, target } = ownComment(c, id);
  if (row.author_id !== c.caller.actorId) throw new BoardError('forbidden');
  const next = { ...row, body: store(c, target, id, body), edited_at: c.now };
  if (next.body === row.body) return dto(c, row);
  c.db.update(s.comments).set(next).where(eq(s.comments.id, id)).run();
  c.emit({ entity: 'comment', id, op: 'updated', project: target.project, taskId: target.taskId ?? undefined, changes: { body: [row.body, next.body] } });
  return dto(c, next);
}

export function archiveComment(c: Ctx, id: string): Comment {
  const { row, target } = ownComment(c, id);
  if (row.author_id !== c.caller.actorId) c.requireOwner();
  const next = { ...row, archived_at: c.now };
  c.db.update(s.comments).set({ archived_at: c.now }).where(eq(s.comments.id, id)).run();
  unindex(c, 'comment', id);
  c.emit({ entity: 'comment', id, op: 'archived', project: target.project, taskId: target.taskId ?? undefined });
  return dto(c, next);
}
