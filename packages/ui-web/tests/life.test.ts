import type { ProjectOverview, Space, Task } from '@task-board/core';
import { beforeEach, expect, it } from 'vitest';

// Hiding Vida lives in the storage of this computer: here, a pretend one.
const kept = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  },
});

const { apart, halves, inPick, leadOf, match, news, recap } = await import('../src/derive.ts');
const { readLife, saveLife, S } = await import('../src/store.ts');
const { s } = await import('../src/strings/index.ts');

const space = (id: string, outside_work: boolean) => ({ id, name: id, slug: id, outside_work }) as Space;
const view = (id: string, space_id: string) => ({ project: { id, space_id, name: id, key: id.toUpperCase(), status: 'active', origin: 'local' }, counts: {}, launch: {} }) as unknown as ProjectOverview;
const task = (id: string, project_id: string, category: Task['category'] = 'doing') =>
  ({ id, key: id, title: id, project_id, category, parent: null, due_date: null, origin: 'local', status_id: category, position: 'a', updated_at: '2026-12-10T10:00:00.000Z', created_at: '2026-12-10T10:00:00.000Z', note: null, block: null }) as unknown as Task;

beforeEach(() => {
  kept.clear();
  S.spaces = [space('work', false), space('life', true)];
  S.projects = [view('code', 'work'), view('vida', 'life')];
  S.tasks = new Map([task('t1', 'code'), task('t2', 'vida')].map((t) => [t.id, t]));
  S.jira = null;
  S.pick = [];
  S.q = '';
  S.log = [
    { seq: 1, at: '2026-12-10T10:00:00.000Z', by: 'Ana', task: 't1', kind: 'move', from: 'todo', to: 'doing' },
    { seq: 2, at: '2026-12-10T11:00:00.000Z', by: 'Ana', task: 't2', kind: 'move', from: 'todo', to: 'done' },
  ];
});

it('keeps Vida out of the board, «Dónde quedaste» and the totals when nothing is chosen', () => {
  expect(apart('vida')).toBe(true);
  expect(apart('code')).toBe(false);
  expect(inPick('vida')).toBe(false);
  expect(halves().map((t) => t.id)).toEqual(['t1']);
  expect([...S.tasks.values()].filter(match).map((t) => t.id)).toEqual(['t1']);
  expect(leadOf().open).toBe(1);
});

it('keeps Vida out of «Desde ayer» unless it is chosen', () => {
  expect(news().map((e) => e.task)).toEqual(['t1']);
  expect(recap()).toBe(s.status.recap(0, 1, 0, 0));
  S.pick = ['vida'];
  expect(news().map((e) => e.task)).toEqual(['t1', 't2']);
});

it('shows Vida when he chooses its space', () => {
  S.pick = ['vida'];
  expect(halves().map((t) => t.id)).toEqual(['t2']);
  expect([...S.tasks.values()].filter(match).map((t) => t.id)).toEqual(['t2']);
});

it('keeps hiding Vida on this computer only', () => {
  expect(readLife()).toEqual({ hide: false, warned: false });
  saveLife({ hide: true, warned: false });
  expect(readLife()).toEqual({ hide: true, warned: false });
  kept.set('task-board.life', '{bad');
  expect(readLife()).toEqual({ hide: false, warned: false });
});
