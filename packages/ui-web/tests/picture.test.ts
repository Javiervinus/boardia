import { APP_VERSION, type JiraState } from '@task-board/core';
import { beforeEach, expect, it } from 'vitest';

// The picture lives in the storage of the page: here, a pretend one.
const kept = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  },
});

const { jiraShape } = await import('../src/jira.ts');
const { forgetPicture, loadPicture, S } = await import('../src/store.ts');

/** A task of Jira as the server of 0.8.1 sent it, and as the app of 0.8.1 kept it in its picture. */
const old = {
  key: 'AC-7',
  title: 'Guardar dónde quedó',
  url: 'https://example.test/browse/AC-7',
  status: 'En Dev',
  category: 'doing',
  due_date: null,
  updated_at: '2030-01-10T14:00:00.000Z',
  parent_key: 'AC-6',
  sprint: 'Sprint 1',
};
const oldJira = { project_id: 'p', site: 'example.test', connected_at: '2030-01-01T00:00:00.000Z', expires_on: null, read_at: '2030-01-10T14:00:00.000Z', error: null, sprints: [], items: [old] };
const picture = (more: object = {}) =>
  JSON.stringify({ me: { id: 'a', kind: 'human', name: 'Ana' }, spaces: [], statuses: [{ id: 's', name: 'Por hacer', category: 'todo' }], labels: [], projects: [], jira: oldJira, seq: 3, at: '2030-01-10T14:00:00.000Z', seenAt: null, log: [], marks: [], rowMarks: [], tasks: [], ...more });

beforeEach(() => {
  kept.clear();
  forgetPicture();
});

it('gives a task of an older Jira every field the screens read', () => {
  const [item] = jiraShape(oldJira as unknown as JiraState)!.items;
  expect(item).toMatchObject({ key: 'AC-7', type: { kind: 'sub', name: '' }, since: old.updated_at, code: null, assignee: null, mine: true, column: null, status_id: '' });
  expect(jiraShape({ ...oldJira, items: [{ ...old, parent_key: null }] } as unknown as JiraState)!.items[0]!.type.kind).toBe('task');
  expect(jiraShape(null)).toBeNull();
});

it('keeps what a newer Jira says', () => {
  const now = { ...old, status_id: '3', column: 2, type: { kind: 'bug', name: 'Error' }, assignee: 'Paula', mine: false, since: '2030-01-08T00:00:00.000Z', code: { pr: null, branch: true } };
  const shaped = jiraShape({ ...oldJira, writes: true, items: [now] } as unknown as JiraState)!;
  expect(shaped.items[0]).toEqual(now);
  expect(shaped.writes).toBe(true);
});

it('drops the picture of another version, so the start goes on to the server', () => {
  kept.set('task-board.picture', picture());
  expect(loadPicture()).toBe(false);
  expect(kept.has('task-board.picture')).toBe(false);
  expect(S.jira).toBeNull();
  expect(S.statuses).toEqual([]);
});

it('opens with a picture of this version, and its Jira with every field', () => {
  kept.set('task-board.picture', picture({ version: APP_VERSION }));
  expect(loadPicture()).toBe(true);
  expect(S.seq).toBe(3);
  expect(S.jira!.items[0]!.type).toEqual({ kind: 'sub', name: '' });
  expect('version' in S).toBe(false);
});

it('forgets a picture that could not be drawn', () => {
  kept.set('task-board.picture', picture({ version: APP_VERSION }));
  loadPicture();
  S.mode = 'ready';
  forgetPicture();
  expect(kept.has('task-board.picture')).toBe(false);
  expect([S.mode, S.seq, S.jira, S.tasks.size]).toEqual(['start', 0, null, 0]);
});
