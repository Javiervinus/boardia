import type { ChangeWho, CommitSignalInput, HistoryPoint, HomeChange, HomeChanges } from '@task-board/core';
import { and, asc, desc, eq, gt, inArray, ne } from 'drizzle-orm';
import type { Ctx } from './context.ts';
import * as s from './schema.ts';

/**
 * The last change of this board. Keys of devices are left out with `content`: each home adds the keys of its own devices,
 * and those are not part of what the two homes compare.
 */
export function tip(c: Ctx, content = false): HistoryPoint {
  const row = c.db.select({ seq: s.events.seq, id: s.events.id }).from(s.events).where(content ? ne(s.events.entity_type, 'token') : undefined).orderBy(desc(s.events.seq)).limit(1).get();
  return row ? { seq: row.seq, event_id: row.id } : { seq: 0, event_id: null };
}

/** True when this board has that same change at that same number: everything up to there is alike. */
export function holds(c: Ctx, point: HistoryPoint): boolean {
  if (point.seq === 0) return true;
  return c.db.select({ id: s.events.id }).from(s.events).where(eq(s.events.seq, point.seq)).get()?.id === point.event_id;
}

/** Changes that give the same result when they are sent again. Nothing joins this list without a test. */
const isRepeatable = (row: { entity_type: string; op: string }) => row.entity_type === 'activity' && row.op === 'commits';

const ITEMS = 50;

/** What changed after `seq`, counted by who did it, with the repeatable commits ready to note again. Keys of devices do not count. */
export function changesSince(c: Ctx, seq: number): HomeChanges {
  const rows = c.db.select().from(s.events).where(and(gt(s.events.seq, seq), ne(s.events.entity_type, 'token'))).orderBy(desc(s.events.seq)).all();
  const by: Record<ChangeWho, number> = { person: 0, agent: 0, integration: 0, collector: 0 };
  const items: HomeChange[] = [];
  const commits = new Map<string, CommitSignalInput[]>();
  for (const row of rows) {
    const repeatable = isRepeatable(row);
    const actor = c.actor(row.actor_id);
    const who: ChangeWho = repeatable ? 'collector' : actor.kind;
    by[who]++;
    if (items.length < ITEMS) items.push({ seq: row.seq, at: row.at, who, actor, entity_type: row.entity_type, op: row.op, project_id: row.project_id, task_id: row.task_id, project: null, task: null, title: null, repeatable });
    if (!repeatable) continue;
    // The signals of one call are saved together with its event, at the same moment.
    const signals = c.db.select().from(s.activitySignals).where(and(eq(s.activitySignals.repo_id, row.entity_id), eq(s.activitySignals.seen_at, row.at), eq(s.activitySignals.project_id, row.project_id ?? ''))).orderBy(asc(s.activitySignals.at)).all();
    const ids = signals.flatMap((x) => x.task_id ?? []);
    const keys = new Map(ids.length ? c.db.select({ id: s.tasks.id, key: s.tasks.key }).from(s.tasks).where(inArray(s.tasks.id, ids)).all().map((x) => [x.id, x.key]) : []);
    const list = commits.get(row.entity_id) ?? [];
    for (const signal of signals) list.push({ sha: signal.sha, title: signal.title, at: signal.at, ...(signal.task_id && keys.has(signal.task_id) && { keys: [keys.get(signal.task_id)!] }) });
    commits.set(row.entity_id, list);
  }
  named(c, items);
  return { total: rows.length, repeatable: by.collector, by, items, more: rows.length > ITEMS, commits: [...commits].map(([repo_id, list]) => ({ repo_id, commits: list })) };
}

/** The keys and the title that the screen shows, as they are in this board now. */
function named(c: Ctx, items: HomeChange[]): void {
  const projectIds = [...new Set(items.flatMap((x) => x.project_id ?? []))];
  const taskIds = [...new Set(items.flatMap((x) => x.task_id ?? []))];
  const projects = new Map(projectIds.length ? c.db.select({ id: s.projects.id, key: s.projects.key, name: s.projects.name }).from(s.projects).where(inArray(s.projects.id, projectIds)).all().map((x) => [x.id, x]) : []);
  const tasks = new Map(taskIds.length ? c.db.select({ id: s.tasks.id, key: s.tasks.key, title: s.tasks.title }).from(s.tasks).where(inArray(s.tasks.id, taskIds)).all().map((x) => [x.id, x]) : []);
  for (const item of items) {
    const project = item.project_id ? projects.get(item.project_id) : undefined;
    const task = item.task_id ? tasks.get(item.task_id) : undefined;
    item.project = project?.key ?? null;
    item.task = task?.key ?? null;
    item.title = task?.title ?? project?.name ?? null;
  }
}

/** True when a repository is still linked here, so its commits can be noted again. */
export const repoHere = (c: Ctx, id: string): boolean => {
  const repo = c.db.select({ archived_at: s.projectRepos.archived_at }).from(s.projectRepos).where(eq(s.projectRepos.id, id)).get();
  return Boolean(repo && !repo.archived_at);
};

/** Every key of a device or agent, to give back to the ones that a new database does not have. */
export const allTokens = (c: Ctx): (typeof s.tokens.$inferSelect)[] => c.db.select().from(s.tokens).all();

/** The attachment files this board needs, each once. */
export const blobList = (c: Ctx): { sha256: string; size: number }[] =>
  c.db.selectDistinct({ sha256: s.attachments.sha256, size: s.attachments.size }).from(s.attachments).orderBy(asc(s.attachments.sha256)).all();
