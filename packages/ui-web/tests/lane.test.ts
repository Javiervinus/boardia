import type { JiraItem, JiraState, Task } from '@task-board/core';
import { expect, it } from 'vitest';
import { waitOf } from '../src/derive.ts';
import { ageClass, daysIn, laneColumns, tintOf } from '../src/lane.ts';

const item = (key: string, more: Partial<JiraItem> = {}): JiraItem => ({ key, title: key, url: '', status: 'Por hacer', category: 'todo', due_date: null, updated_at: '2030-01-10T14:00:00.000Z', parent_key: null, sprint: '1', status_id: '1', column: null, type: { kind: 'task', name: 'Tarea' }, assignee: 'Ana', mine: true, since: new Date().toISOString(), code: null, ...more });
const state = (items: JiraItem[], names?: string[]) => ({ sprints: [{ id: '1', name: 'Sprint 1', ends_at: null }], items, ...(names ? { column_names: { '1': names } } : {}) }) as unknown as JiraState;

it('keeps the columns of the board in its order', () => {
  const names = ['Por hacer', 'En curso', 'En revisión', 'QA', 'Listo para subir', 'En producción', 'Hecho'];
  const lanes = laneColumns(state([item('A-1', { column: 3, category: 'doing' }), item('A-2', { column: 6, category: 'done' })], names));
  expect(lanes.columns.map((c) => c.name)).toEqual(names);
  expect(lanes.columns.map((c) => c.category)).toEqual(['todo', 'doing', 'doing', 'doing', 'doing', 'doing', 'done']);
  expect(lanes.at(item('A-1', { column: 3 }))).toBe(3);
});

it('puts a task outside the board in the first column of its kind', () => {
  const lanes = laneColumns(state([], ['Por hacer', 'En curso', 'Hecho']));
  expect(lanes.at(item('A-1', { column: null, category: 'done' }))).toBe(2);
  expect(lanes.at(item('A-2', { column: 9, category: 'doing' }))).toBe(1);
  expect(lanes.at(item('A-3', { column: null, category: 'todo' }))).toBe(0);
});

it('without the board, makes one column per state, to do first and done last', () => {
  const lanes = laneColumns(state([item('A-1', { status: 'Hecho', category: 'done' }), item('A-2', { status: 'En curso', category: 'doing' }), item('A-3')]));
  expect(lanes.columns.map((c) => c.name)).toEqual(['Por hacer', 'En curso', 'Hecho']);
  expect(lanes.at(item('A-4', { status: 'Hecho' }))).toBe(2);
});

it('counts whole days in the column, amber from three and red from ten', () => {
  const ago = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
  expect(daysIn({ since: ago(0) })).toBe(0);
  expect(daysIn({ since: ago(4) })).toBe(4);
  expect([0, 2, 3, 9, 10, 40].map(ageClass)).toEqual(['', '', 'warn', 'warn', 'late', 'late']);
});

it('gives each person of the board a colour of their own, in the order they appear', () => {
  const jira = { items: ['Paula Mena', 'Diego Soto', 'Paula Mena', 'Bruno León'].map((assignee) => item(assignee, { assignee, mine: false })) };
  // Someone who only writes a comment is asked first, and still comes after the people of the sprint.
  const comment = tintOf('Carla Ruiz', jira);
  expect(['Paula Mena', 'Diego Soto', 'Bruno León'].map((name) => tintOf(name, jira))).toEqual(['violet', 'green', 'blue']);
  expect(comment).toBe('pink');
  expect(tintOf('Paula Mena', { items: [] })).toBe('violet');
  expect(new Set(['Ema', 'Fede', 'Gil'].map((name) => tintOf(name)))).toEqual(new Set(['ochre', 'red', 'violet']));
});

it('says what a task waits for: the reason alone, since the hourglass already says it waits', () => {
  const task = (reason: string) => ({ block: { reason, by: null, since: '2030-01-01' } }) as unknown as Task;
  expect(waitOf(task('Faltan el teléfono de Sol y la lista del equipo'))).toBe('Faltan el teléfono de Sol y la lista del equipo');
  expect(waitOf(task('la hoja de cálculo de Paula'))).toBe('La hoja de cálculo de Paula');
  expect(waitOf(task('Espera respuesta del banco'))).toBe('Espera respuesta del banco');
  const by = { block: { reason: '', by: { id: 'x', key: 'A-1', title: 'Pagos', state: 'open' }, since: '2030-01-01' } } as unknown as Task;
  expect(waitOf(by)).toBe('Espera «Pagos»');
});
