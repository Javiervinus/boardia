import type { ProjectOverview, Space, Task } from '@task-board/core';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';

// The page of Vida runs in a window: here, a pretend one with nothing on screen.
const kept = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) },
  window: globalThis,
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  document: { documentElement: { dataset: {} }, addEventListener() {}, getElementById: () => null, querySelector: () => null },
  addEventListener() {},
});

const { blockRows, groups, lifeTasks, near, openTasks, remind, stateLine, unseenHere, urgent } = await import('../src/life.ts');
const { where } = await import('../src/derive.ts');
const { platform } = await import('../src/platform/index.ts');
const { S } = await import('../src/store.ts');
const { s } = await import('../src/strings/index.ts');

const space = (id: string, outside_work: boolean) => ({ id, name: id, slug: id, outside_work }) as Space;
const view = (id: string, space_id: string) => ({ project: { id, space_id, name: id, key: id.toUpperCase(), status: 'active', origin: 'local' }, counts: {}, launch: {} }) as unknown as ProjectOverview;
const task = (id: string, due_date: string | null, more: Record<string, unknown> = {}) =>
  ({ id, key: id, title: id, project_id: 'vida', category: 'todo', parent: null, due_date, origin: 'local', status_id: 'todo', position: 'a', updated_at: '2026-12-10T10:00:00.000Z', created_at: '2026-12-10T10:00:00.000Z', closed_at: null, created_by: { kind: 'person', name: 'Ana' }, note: null, block: null, ...more }) as unknown as Task;
const put = (...list: Task[]) => (S.tasks = new Map(list.map((t) => [t.id, t])));

const said: string[][] = [];
platform.notify = (title, body) => void said.push([title, body]);

beforeEach(() => {
  // Friday 11 December 2026, at noon.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 11, 12));
  kept.clear();
  said.length = 0;
  S.mode = 'ready';
  S.spaces = [space('work', false), space('life', true)];
  S.projects = [view('code', 'work'), view('vida', 'life')];
  S.q = '';
  S.pick = [];
  S.life = { page: false, hide: false, done: false, asking: null, warned: false };
  put(
    task('later', '2026-12-20'),
    task('late', '2026-12-09'),
    task('none', null),
    task('today', '2026-12-11'),
    task('week', '2026-12-13'),
    task('code', '2026-12-11', { project_id: 'code' }),
    task('sub', '2026-12-11', { parent: 'today' }),
    task('jira', '2026-12-11', { origin: 'jira' }),
    task('gone', '2026-12-11', { category: 'canceled' }),
  );
});
afterAll(() => vi.useRealTimers());

it('lists only its own tasks: no work, subtasks, Jira or canceled ones', () => {
  expect(lifeTasks().map((t) => t.id).sort()).toEqual(['late', 'later', 'none', 'today', 'week']);
});

it('orders by date, puts the ones without a date last and groups them', () => {
  expect(openTasks().map((t) => t.id)).toEqual(['late', 'today', 'week', 'later', 'none']);
  expect(groups().map((g) => [g.group, g.tasks.map((t) => t.id)])).toEqual([
    ['late', ['late']],
    ['today', ['today']],
    ['week', ['week']],
    ['later', ['later']],
    ['none', ['none']],
  ]);
});

it('shows at most six near tasks on «Cómo va» and counts the pressing ones', () => {
  put(task('a', '2026-12-05'), task('b', '2026-12-06'), task('c', '2026-12-07'), task('d', '2026-12-08'), task('f', '2026-12-09'), task('g', '2026-12-11'), task('h', '2026-12-12'), task('e', '2026-12-30'));
  expect(near().map((t) => t.id)).toEqual(['a', 'b', 'c', 'd', 'f', 'g', 'h']);
  expect(blockRows().map((t) => t.id)).toEqual(['a', 'b', 'c', 'd', 'f', 'g']);
  expect(urgent()).toBe(6);
});

it('says when everything is done and when nothing is left', () => {
  put(task('done', '2026-12-11', { category: 'done', closed_at: '2026-12-11T15:00:00.000Z' }), task('far', '2026-12-30'));
  expect(stateLine(true)?.bold).toBe(s.life.allDone);
  put(task('done', '2026-12-11', { category: 'done', closed_at: '2026-12-11T15:00:00.000Z' }));
  expect(stateLine(true)).toEqual({ bold: '', text: s.life.nothing });
});

it('opens the page only while Vida is shown on this computer', () => {
  S.life.page = true;
  expect(where()).toBe('life');
  S.life.hide = true;
  expect(where()).toBe('home');
  expect(unseenHere('vida')).toBe(true);
  expect(unseenHere('code')).toBe(false);
});

it('reminds once the evening before and once in the morning, never while hidden', () => {
  put(task('dentist', '2026-12-12', { title: 'Dentista' }));
  remind(new Date(2026, 11, 11, 18));
  remind(new Date(2026, 11, 11, 19, 1));
  expect(said).toEqual([[s.life.remindEve, 'Dentista']]);
  remind(new Date(2026, 11, 11, 19, 2));
  expect(said).toHaveLength(1);
  S.life.hide = true;
  remind(new Date(2026, 11, 12, 8, 1));
  expect(said).toHaveLength(1);
  S.life.hide = false;
  // The morning went by while hidden: it does not come back later.
  remind(new Date(2026, 11, 12, 8, 2));
  expect(said).toHaveLength(1);
});
