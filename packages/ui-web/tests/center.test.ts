import type { ProjectOverview, Space, Task } from '@task-board/core';
import { beforeEach, expect, it } from 'vitest';

// Round 9c: what the panel in the middle finds and writes, without drawing it.
const kept = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  },
  window: globalThis,
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  document: { documentElement: { dataset: {} }, addEventListener() {}, getElementById: () => null, querySelector: () => null },
  addEventListener() {},
});

const { filterOf, keepDraft, marks, newDraft, read, results, takeDraft } = await import('../src/center.ts');
const { S } = await import('../src/store.ts');
const { s } = await import('../src/strings/index.ts');

const space = (id: string, outside_work: boolean) => ({ id, name: id, slug: id, outside_work }) as Space;
const view = (id: string, space_id: string, extra: object = {}) => ({ project: { id, space_id, name: id, key: id.toUpperCase(), status: 'active', origin: 'local', ...extra }, counts: {}, launch: {}, pages: [] }) as unknown as ProjectOverview;
const task = (id: string, title: string, project_id: string, category: Task['category'] = 'todo') =>
  ({ id, key: id.toUpperCase(), title, project_id, category, status: 'Por hacer', parent: null, due_date: null, origin: 'local', status_id: category, position: 'a', updated_at: '2026-12-10T10:00:00.000Z', created_at: '2026-12-10T10:00:00.000Z', note: null, block: null, labels: [] }) as unknown as Task;
const ask = (q: string) => ({ q, sem: 'none' as const, meant: null, late: false, remote: null, jira: false, makeIn: 'Por ordenar' });

beforeEach(() => {
  kept.clear();
  S.spaces = [space('work', false), space('life', true)];
  S.projects = [view('code', 'work'), view('inbox', 'work', { is_inbox: true }), view('casa', 'life')];
  S.tasks = new Map([task('t1', 'Revisar factura del mes', 'code'), task('t2', 'Pagar factura de luz', 'casa'), task('t3', 'Llamar al banco', 'code')].map((t) => [t.id, t]));
  S.jira = null;
  S.pick = [];
  S.q = '';
  S.life.hide = false;
  S.statuses = [];
});

it('shows recent work and the filters before he types', () => {
  const r = results(ask(''));
  expect(r.items[0]).toEqual({ h: s.center.filters });
  expect(r.opts.map((d) => d.type)).toEqual(['filter', 'filter', 'filter']);
  expect(r.none).toBe(false);
});

it('finds his tasks and Vida apart, with Crear always there', () => {
  const r = results(ask('factura'));
  const types = r.opts.map((d) => `${d.type}:${d.id ?? ''}`);
  expect(types).toContain('task:t1');
  expect(types).toContain('vida:t2');
  expect(r.opts.some((d) => d.type === 'make')).toBe(true);
  expect(r.pick).toBe(0);
});

it('keeps Vida out of the results while it is hidden', () => {
  S.life.hide = true;
  const r = results(ask('factura'));
  expect(r.opts.some((d) => d.type === 'vida')).toBe(false);
  expect(r.say).toBe(s.center.lifeHidden);
});

it('says nothing was found and picks Crear', () => {
  const r = results(ask('zzzz qqqq'));
  expect(r.none).toBe(true);
  expect(r.items).toContainEqual({ line: 'none', text: s.center.none('zzzz qqqq') });
  expect(r.opts[r.pick]?.type).toBe('make');
});

it('fixes a typo and says with what', () => {
  const r = results(ask('factrua'));
  expect(r.items[0]).toEqual({ line: 'fix', text: s.center.fixed, bold: '«factura»' });
  expect(r.opts.some((d) => d.id === 't1')).toBe(true);
});

it('shows nothing found only with a typo it cannot correct, like the prototype', () => {
  // «ppag» is one letter off the start of «Pagar», but no word of the titles is one letter off «ppag».
  const r = results(ask('ppag'));
  expect(r.none).toBe(true);
  expect(r.items).toContainEqual({ line: 'none', text: s.center.none('ppag') });
  expect(r.opts.some((d) => d.id === 't2')).toBe(false);
});

it('bolds what matched in every row it shows', () => {
  const r = results(ask('pagar'));
  for (const it of r.items) if ('d' in it && it.d.id) expect(marks(it.d.title, it.words).some((m) => m.bold)).toBe(true);
});

it('leaves Crear without a place when there is no project to save in', () => {
  const r = results({ ...ask('bloq'), makeIn: '' });
  expect(r.opts.find((d) => d.type === 'make')?.ctx).toBe('');
});

it('waits for «Por significado» under the exact results, never before them', () => {
  const r = results({ ...ask('factura'), sem: 'on', late: true });
  const at = r.items.findIndex((x) => 'h' in x && x.h === s.center.meaning);
  const task1 = r.items.findIndex((x) => 'd' in x && x.d.id === 't1');
  expect(task1).toBeGreaterThanOrEqual(0);
  expect(at).toBeGreaterThan(task1);
});

it('says Jira is down and keeps what it already has', () => {
  const r = results({ ...ask('factura'), jira: true, remote: { q: 'factura', list: [], down: true } });
  expect(r.items).toContainEqual({ line: 'down', text: s.center.jiraDown });
});

it('marks the words he typed, in bold', () => {
  expect(marks('Revisar factura', ['fact'])).toEqual([
    { text: 'Revisar', bold: false },
    { text: ' ', bold: false },
    { text: 'fact', bold: true },
    { text: 'ura', bold: false },
  ]);
  expect(marks('Sin nada', undefined)).toEqual([{ text: 'Sin nada', bold: false }]);
});

it('turns a filter row into the filter of the board', () => {
  const r = results(ask(''));
  const f = filterOf(r.opts[0]!);
  expect(f?.id).toBe(r.opts[0]!.filter);
  expect(filterOf({ k: 'x:luz', type: 'text', q: 'luz', title: '', ctx: '', fields: [] })).toEqual({ id: 'text', name: '«luz»', q: 'luz' });
});

it('reads the date in the words until he picks one', () => {
  const d = read({ ...newDraft({ title: 'Llamar mañana' }) });
  expect(d.got).toBe(true);
  expect(d.due).not.toBeNull();
  const picked = read({ ...d, manual: true, due: null, got: false, title: 'Llamar mañana otra vez' });
  expect(picked.due).toBeNull();
});

it('keeps a draft once, and only where a task can go', () => {
  const d = newDraft({ title: 'Algo pendiente', project: 'code' });
  keepDraft(d);
  expect(newDraft().title).toBe('Algo pendiente');
  expect(takeDraft()).toBeNull();
  keepDraft({ ...d, title: '   ' });
  expect(takeDraft()).toBeNull();
});
