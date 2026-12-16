import { addDays, dayOf, DUE_GROUPS, dueGroup, remindersBetween, whenText, type LifeList, type LifeReminder, type Task } from '@task-board/core';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { Ctx, getSpace, type SpaceRow } from './context.ts';
import * as s from './schema.ts';
import { taskDtos } from './tasks-read.ts';

/** How far back the done tasks of the list go. */
export const LIFE_DONE_DAYS = 30;
/** The longest window of reminders one reading gives. */
const REMINDER_WINDOW_DAYS = 31;

/** The spaces kept outside work, or the one asked for. */
function lifeSpaces(c: Ctx, ref?: string): SpaceRow[] {
  if (ref) return [getSpace(c, ref)];
  return c.spaces.filter((space) => space.outside_work && !space.archived_at && c.canRead(space.id));
}

function lifeTasks(c: Ctx, spaces: SpaceRow[]): Task[] {
  if (!spaces.length) return [];
  const rows = c.db.select({ task: s.tasks }).from(s.tasks)
    .innerJoin(s.projects, eq(s.projects.id, s.tasks.project_id))
    .where(and(inArray(s.projects.space_id, spaces.map((space) => space.id)), isNull(s.projects.archived_at), isNull(s.tasks.archived_at), isNull(s.tasks.parent_id)))
    .orderBy(asc(s.tasks.position), asc(s.tasks.id)).all();
  return taskDtos(c, rows.map((r) => r.task));
}

const byDay = (a: Task, b: Task) => (a.due_date ?? '').localeCompare(b.due_date ?? '');

/** The list by date of the spaces outside work, or of one space. */
export function lifeList(c: Ctx, space?: string): LifeList {
  const today = dayOf(new Date(c.now));
  const spaces = lifeSpaces(c, space);
  const doneSince = new Date(Date.parse(c.now) - LIFE_DONE_DAYS * 86_400_000).toISOString();
  const tasks = lifeTasks(c, spaces);
  const groups = DUE_GROUPS.map((group) => {
    const found = tasks.filter((task) => dueGroup(task, today) === group);
    if (group === 'done') return { group, tasks: found.filter((task) => (task.closed_at ?? '') >= doneSince).sort((a, b) => (b.closed_at ?? '').localeCompare(a.closed_at ?? '')) };
    return { group, tasks: group === 'none' ? found : found.sort(byDay) };
  });
  return { today, spaces: spaces.map(({ id, slug, name }) => ({ id, slug, name })), groups };
}

/** The reminders of the spaces outside work that fall in `(since, until]`. Hiding the list is decided by each computer. */
export function lifeReminders(c: Ctx, { since, until }: { since: Date; until: Date }): LifeReminder[] {
  const last = new Date(Math.min(until.getTime(), since.getTime() + REMINDER_WINDOW_DAYS * 86_400_000));
  return remindersBetween(lifeTasks(c, lifeSpaces(c)), { since, until: last }).map(({ task, kind, at }) => ({
    kind,
    at,
    when: whenText(task.due_date!, kind === 'eve' ? addDays(task.due_date!, -1) : task.due_date!),
    task,
  }));
}
