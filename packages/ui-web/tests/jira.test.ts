import type { JiraItem, JiraState, Status } from '@task-board/core';
import { expect, it } from 'vitest';
import { jiraTasks } from '../src/jira.ts';

const statuses = (['todo', 'doing', 'done'] as const).map((category) => ({ id: category, name: category, category }) as Status);
const item = (key: string, more: Partial<JiraItem> = {}): JiraItem => ({ key, title: key, url: '', status: '', category: 'todo', due_date: null, updated_at: '2030-01-10T14:00:00.000Z', parent_key: null, sprint: '1', status_id: '1', column: 0, type: { kind: 'task', name: 'Tarea' }, assignee: 'Ana', mine: true, since: '2030-01-10T14:00:00.000Z', code: null, ...more });
const state = (items: JiraItem[]) => ({ project_id: 'p', sprints: [], items }) as unknown as JiraState;

it('has nothing without a connection', () => expect(jiraTasks(null, statuses)).toEqual([]));

it('puts first what is due', () => {
  const list = jiraTasks(state([item('AC-1'), item('AC-2', { due_date: '2030-01-20' }), item('AC-3', { due_date: '2030-01-12' })]), statuses);
  expect(list.map((x) => x.key)).toEqual(['AC-3', 'AC-2', 'AC-1']);
});

it('joins a subtask with its parent only when both are in the same part of the page', () => {
  const list = jiraTasks(state([item('AC-1'), item('AC-2', { parent_key: 'AC-1' }), item('AC-3', { parent_key: 'AC-1', sprint: null }), item('AC-4', { parent_key: 'AC-9' })]), statuses);
  expect(list.map((x) => [x.key, x.parent?.key, x.external_parent_key])).toEqual([['AC-1', undefined, null], ['AC-2', 'AC-1', 'AC-1'], ['AC-3', undefined, 'AC-1'], ['AC-4', undefined, 'AC-9']]);
});
