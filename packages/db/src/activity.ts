import { COLLECTOR_LATE_HOURS, newId, visibleText, type CollectorState, type Input } from '@task-board/core';
import { asc, eq } from 'drizzle-orm';
import { Ctx, getProject, notFound, type ProjectRow } from './context.ts';
import * as s from './schema.ts';
import { findTask } from './tasks-read.ts';

/** A commit goes to the task its message names, also by an old key. Without a key it goes to the project. */
export function addCommits(c: Ctx, input: Input<'commits'>): { added: number } {
  const repo = c.db.select().from(s.projectRepos).where(eq(s.projectRepos.id, input.repo_id)).get();
  if (!repo || repo.archived_at) throw notFound(input.repo_id);
  const project = getProject(c, repo.project_id);
  const touched = new Map<string, { project: ProjectRow; n: number }>();
  for (const commit of input.commits) {
    const task = commit.keys?.map((key) => findTask(c, key)).find((found) => found !== null) ?? null;
    const owner = task ? getProject(c, task.project_id) : project;
    const row = { id: newId(), repo_id: repo.id, project_id: owner.id, task_id: task?.id ?? null, sha: commit.sha, title: visibleText(commit.title).slice(0, 300), at: new Date(commit.at).toISOString(), seen_at: c.now };
    if (!c.db.insert(s.activitySignals).values(row).onConflictDoNothing().returning({ id: s.activitySignals.id }).get()) continue;
    const entry = touched.get(owner.id) ?? { project: owner, n: 0 };
    touched.set(owner.id, { ...entry, n: entry.n + 1 });
  }
  // Observed work, not a change of the board: it only tells live screens to look again.
  for (const { project, n } of touched.values()) c.emit({ entity: 'activity', id: repo.id, op: 'commits', project, changes: { commits: [null, n] } });
  return { added: [...touched.values()].reduce((sum, { n }) => sum + n, 0) };
}

const state = (row: typeof s.collectorHeartbeats.$inferSelect, now: string): CollectorState => ({ ...row, late: Date.parse(now) - Date.parse(row.at) > COLLECTOR_LATE_HOURS * 3_600_000 });

export function heartbeat(c: Ctx, input: Input<'heartbeat'>): CollectorState {
  const row = { machine: input.machine, at: c.now, repos: input.repos };
  c.db.insert(s.collectorHeartbeats).values(row).onConflictDoUpdate({ target: s.collectorHeartbeats.machine, set: row }).run();
  return state(row, c.now);
}

export const collectors = (c: Ctx): CollectorState[] => c.db.select().from(s.collectorHeartbeats).orderBy(asc(s.collectorHeartbeats.machine)).all().map((row) => state(row, c.now));
