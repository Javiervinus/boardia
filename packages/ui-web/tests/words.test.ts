import type { ProjectOverview, Status, StatusCategory, Task } from '@task-board/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { doneOf, halves, inColumn, launchOf, match, missing, nextOf, whyOpen } from '../src/derive.ts';
import { S } from '../src/store.ts';
import { days, initials, keepKeys, level, norm } from '../src/words.ts';

describe('words', () => {
  it('counts days of the calendar, not hours', () => {
    const now = new Date(2026, 2, 10, 0, 5);
    expect(days(new Date(2026, 2, 9, 23, 55).toISOString(), now)).toBe(1);
    expect(days('2026-03-10', now)).toBe(0);
    expect(days('2026-03-12', now)).toBe(-2);
    expect([0, 2, 3, 7, 8, 20, 21].map(level)).toEqual([0, 0, 1, 1, 2, 2, 3]);
  });

  it('makes initials from any name', () => {
    expect(['El Faro', 'MiHuerto', 'taza', 'Cocina de barrio', 'Casa en la playa'].map(initials)).toEqual(['EF', 'MH', 'TA', 'CB', 'CP']);
    expect(norm('Árbol Ñ')).toBe('arbol n');
  });

  it('opens a reason as part of a longer sentence', () => {
    expect(['Falta el sello.', 'Falta algo...', 'Falta'].map(whyOpen)).toEqual(['Falta el sello', 'Falta algo...', 'Falta']);
  });
});

describe('what the screens read', () => {
  const task = (id: string, category: StatusCategory, more: Partial<Task> = {}): Task =>
    ({ id, key: id, title: id, project_id: 'p', category, status_id: category, position: id, parent: null, for_launch: false, labels: [], origin: 'local', block: null, note: null, updated_at: `2026-01-0${id.length}`, closed_at: null, ...more }) as unknown as Task;
  const parent = { id: 'a', key: 'a', title: 'a' } as unknown as NonNullable<Task['parent']>;
  const put = (...list: Task[]) => (S.tasks = new Map(list.map((t) => [t.id, t])));

  beforeEach(() => {
    S.projects = [{ project: { id: 'p', name: 'El Faro', status: 'active', note: null } }] as unknown as ProjectOverview[];
    S.statuses = (['todo', 'doing', 'done', 'canceled'] as const).map((category) => ({ id: category, name: category, category }) as Status);
    S.pick = [];
    S.q = '';
    S.subs = false;
  });

  it('shows as half done a task whose subtasks moved', () => {
    put(task('a', 'todo'), task('a1', 'done', { parent }), task('a2', 'canceled', { parent }), task('b', 'todo'), task('ccc', 'doing'));
    expect(halves().map((t) => t.id)).toEqual(['ccc', 'a']);
    expect(doneOf('a')).toEqual([1, 1]);
  });

  it('counts a marked subtask with its marked parent', () => {
    put(task('a', 'doing', { for_launch: true }), task('a1', 'todo', { parent, for_launch: true }), task('b', 'done', { for_launch: true }), task('c', 'todo'));
    expect(launchOf('p').map((t) => t.id)).toEqual(['a', 'b']);
    expect(missing('p')).toBe(1);
  });

  it('says what is next: due, half done, to launch, waiting, and blocked last', () => {
    const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
    const block = { reason: 'Falta el sello' } as unknown as Task['block'];
    const list = [task('far', 'todo', { due_date: day(30) }), task('soon', 'todo', { due_date: day(3) }), task('half', 'doing'), task('launch', 'todo', { for_launch: true }), task('wait', 'todo', { block, due_date: day(1) })];
    const next = (...gone: string[]) => {
      put(...list.filter((t) => !gone.includes(t.id)));
      return nextOf('p')?.id;
    };
    expect([next(), next('soon'), next('soon', 'half'), next('soon', 'half', 'launch'), next('soon', 'half', 'launch', 'far'), next(...list.map((t) => t.id))]).toEqual(['soon', 'half', 'launch', 'far', 'wait', undefined]);
  });

  it('finds without accents, and a subtask only when its parent does not match', () => {
    put(task('a', 'todo', { title: 'Jardín' }), task('a1', 'todo', { parent, title: 'Regar el jardín' }), task('a2', 'todo', { parent, title: 'Abono' }));
    const seen = () => inColumn('todo').filter(match).map((t) => t.id);
    expect(seen()).toEqual(['a']);
    S.q = 'jardin';
    expect(seen()).toEqual(['a']);
    S.q = 'abono';
    expect(seen()).toEqual(['a2']);
  });
});

describe('keepKeys', () => {
  it('keeps a Jira key on one line and leaves other hyphens alone', () => {
    expect(keepKeys('Espera las dos propuestas, FARO-12 y FARO-34.')).toBe('Espera las dos propuestas, FARO-\u206012 y FARO-\u206034.');
    expect(keepKeys('Wi-Fi del 2-3 de enero')).toBe('Wi-Fi del 2-3 de enero');
  });
});
