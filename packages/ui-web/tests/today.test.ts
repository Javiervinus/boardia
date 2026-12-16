import type { JiraItem, JiraState, Status } from '@task-board/core';
import { beforeEach, expect, it } from 'vitest';
import { filterableOf, hit, leadOf, sprintDone } from '../src/derive.ts';
import { jiraTasks } from '../src/jira.ts';
import { S } from '../src/store.ts';

/**
 * A board of Jira with the order of columns he saved, as the server sends it: the place gives the category, so
 * «Avanzado», «En Dev» and «Listo para Prod» come in progress even when Jira calls them to do.
 */
const NAMES = ['Tareas por hacer', 'En curso', 'Avanzado', 'En Dev', 'Listo para Prod', 'Finalizada'];
const KINDS = ['todo', 'doing', 'doing', 'doing', 'doing', 'done'] as const;
const statuses = (['todo', 'doing', 'done', 'canceled'] as const).map((category) => ({ id: category, name: category, category }) as Status);
const item = (column: number): JiraItem => ({
  key: `AC-${column + 1}`,
  title: `Tarea ${column + 1}`,
  url: '',
  status: NAMES[column]!,
  category: KINDS[column]!,
  due_date: null,
  updated_at: '2030-01-10T14:00:00.000Z',
  parent_key: null,
  sprint: '1',
  status_id: String(10 + column),
  column,
  type: { kind: 'task', name: 'Tarea' },
  assignee: 'Ana',
  mine: true,
  since: '2030-01-10T14:00:00.000Z',
  code: null,
});
const jira = { project_id: 'p', sprints: [{ id: '1', name: 'Sprint 1', ends_at: null }], items: NAMES.map((_, i) => item(i)), column_names: { '1': NAMES } } as unknown as JiraState;
const byStatus = (name: string) => [...S.tasks.values()].find((t) => t.title === `Tarea ${NAMES.indexOf(name) + 1}`)!;
const shown = (q: string) => {
  S.q = q;
  return [...S.tasks.values()].filter(hit).map((t) => jira.items.find((x) => x.title === t.title)!.status);
};

beforeEach(() => {
  S.statuses = statuses;
  S.jira = jira;
  S.pick = [];
  S.q = '';
  S.tasks = new Map(jiraTasks(jira, statuses).map((t) => [t.id, t]));
});

it('counts Avanzado, En Dev and Listo para Prod as started in «Hoy»', () => {
  expect(leadOf()).toMatchObject({ open: 5, started: 4 });
  for (const name of ['Avanzado', 'En Dev', 'Listo para Prod']) expect(byStatus(name).category).toBe('doing');
});

it('counts them as open, not done, in the totals of the sprint', () => {
  expect(sprintDone()).toEqual([1, 6]);
});

it('finds them with the started filters and not with «por hacer»', () => {
  const started = ['En curso', 'Avanzado', 'En Dev', 'Listo para Prod'];
  expect(shown('empezadas')).toEqual(started);
  expect(shown('en curso')).toEqual(started);
  expect(shown('por hacer')).toEqual(['Tareas por hacer']);
  expect(shown('pendientes')).toEqual(['Tareas por hacer', ...started]);
  for (const name of ['Avanzado', 'En Dev', 'Listo para Prod']) expect(filterableOf(byStatus(name))).toMatchObject({ category: 'doing', started: true });
});
