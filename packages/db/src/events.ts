import type { BoardEvent, Input } from '@task-board/core';
import { and, asc, desc, eq, gt, inArray, lt, max } from 'drizzle-orm';
import { Ctx, getProject, type EventRow } from './context.ts';
import * as s from './schema.ts';
import { findTask, getTask } from './tasks-read.ts';

const OWNER_ENTITIES = new Set(['token', 'space', 'instance', 'connection']);

/** What this caller can know of an event. The project's space of today decides, not the one it had then. */
export function eventFor(c: Ctx, row: EventRow): BoardEvent | null {
  const changes = { ...row.changes };
  let cause = row.cause;
  if (!c.caller.owner) {
    if (OWNER_ENTITIES.has(row.entity_type)) return null;
    const space = row.project_id ? spaceOf(c, row.project_id) : row.space_id;
    if (space && !c.canRead(space)) return null;
    if (row.op === 'project_changed' && !c.canRead(spaceOf(c, String(changes.project_id?.[0])) ?? '')) {
      changes.key = [null, changes.key?.[1]];
      changes.project_id = [null, changes.project_id?.[1]];
    }
    if (cause?.key && !findTask(c, cause.key)) cause = { type: cause.type, key: null };
    for (const field of ['blocked_by_task_id', 'unblocked_by_task_id']) delete changes[field];
  }
  return { id: row.id, seq: row.seq, at: row.at, actor: c.actor(row.actor_id), entity_type: row.entity_type, entity_id: row.entity_id, project_id: row.project_id, task_id: row.task_id, op: row.op, changes, cause };
}

const spaceOf = (c: Ctx, projectId: string): string | null => c.db.select({ space: s.projects.space_id }).from(s.projects).where(eq(s.projects.id, projectId)).get()?.space ?? null;

export const lastSeq = (c: Ctx): number => c.db.select({ seq: max(s.events.seq) }).from(s.events).get()?.seq ?? 0;

export const eventsSince = (c: Ctx, seq: number, limit: number): EventRow[] => c.db.select().from(s.events).where(gt(s.events.seq, seq)).orderBy(asc(s.events.seq)).limit(limit).all();

export interface HistoryQuery {
  task?: string | undefined;
  /** With the task, what happened to its subtasks. */
  subtasks?: boolean | undefined;
  project?: string | undefined;
  before?: number | undefined;
  /** Only what came after this number. */
  since?: number | undefined;
  limit?: number | undefined;
}

export function history(c: Ctx, query: HistoryQuery): BoardEvent[] {
  const limit = Math.min(query.limit ?? 50, 200);
  const task = query.task ? getTask(c, query.task).id : undefined;
  const family = task && query.subtasks ? c.db.select({ id: s.tasks.id }).from(s.tasks).where(eq(s.tasks.parent_id, task)).all().map((row) => row.id) : [];
  const scope = and(task ? inArray(s.events.task_id, [task, ...family]) : undefined, query.project ? eq(s.events.project_id, getProject(c, query.project).id) : undefined, query.since === undefined ? undefined : gt(s.events.seq, query.since));
  const found: BoardEvent[] = [];
  let before = query.before ?? Number.MAX_SAFE_INTEGER;
  // Hidden events do not use up the page, so a full page never tells how many there are.
  while (found.length < limit) {
    const rows = c.db.select().from(s.events).where(and(scope, lt(s.events.seq, before))).orderBy(desc(s.events.seq)).limit(limit).all();
    found.push(...rows.flatMap((row) => eventFor(c, row) ?? []));
    if (rows.length < limit) break;
    before = rows.at(-1)!.seq;
  }
  return found.slice(0, limit);
}

export const readMarks = (c: Ctx): { entity_type: string; entity_id: string; seq: number; at: string }[] =>
  c.db.select().from(s.readMarks).where(eq(s.readMarks.actor_id, c.caller.actorId)).all().map(({ actor_id: _, ...mark }) => mark);

export function setReadMark(c: Ctx, input: Input<'readMark'>): { ok: true } {
  const row = { actor_id: c.caller.actorId, entity_type: input.entity_type, entity_id: input.entity_id ?? '', seq: Math.min(input.seq, lastSeq(c)), at: c.now };
  c.db.insert(s.readMarks).values(row).onConflictDoUpdate({ target: [s.readMarks.actor_id, s.readMarks.entity_type, s.readMarks.entity_id], set: row }).run();
  return { ok: true };
}
