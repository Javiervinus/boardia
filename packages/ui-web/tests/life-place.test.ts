import type { ProjectOverview, Space } from '@task-board/core';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it } from 'vitest';

// Where Vida goes, as approved: the last block of «Cómo va», and a fixed row at the foot of the sidebar elsewhere.
// Never among the folders, whatever their order or how many projects they hold.
const kept = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) },
  window: globalThis,
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  document: { documentElement: { dataset: {} }, addEventListener() {}, removeEventListener() {}, getElementById: () => null, querySelector: () => null, fonts: undefined },
  addEventListener() {},
  removeEventListener() {},
});

const { Side } = await import('../src/ui/Side.tsx');
const { BLOCK_ROWS } = await import('../src/life.ts');
const { S } = await import('../src/store.ts');

const space = (id: string, outside_work = false) => ({ id, name: id, slug: id, outside_work }) as Space;
const view = (id: string, space_id: string): ProjectOverview => ({
  project: { id, key: id.toUpperCase(), name: id, space_id, space: space_id, summary: '', audience: '', goal: '', status: 'active', position: id, icon: {}, note: null, home_page_id: null, origin: 'local', connection_id: null, is_inbox: false, version: 1, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', archived_at: null },
  left: 'none', left_task: null, health: [], half_done: [], counts: { open: 0, doing: 0, blocked: 0, overdue: 0 }, launch: { open: 0, total: 0 }, last_activity_at: null, last_commit_at: null, pages: [],
}) as unknown as ProjectOverview;
const many = (space_id: string, n: number) => Array.from({ length: n }, (_, i) => view(`${space_id}-${i}`, space_id));

beforeEach(() => {
  kept.clear();
  S.mode = 'ready';
  S.q = '';
  S.pick = [];
  S.tasks = new Map();
  S.life = { page: false, hide: false, done: false, asking: null, warned: false };
});


const place = (order: Space[], projects: ProjectOverview[], to: 'home' | 'board') => {
  S.spaces = order;
  S.projects = projects;
  S.view = to;
  const html = renderToStaticMarkup(createElement(Side));
  const vida = html.indexOf('class="v-sec"');
  const folders = order.filter((x) => !x.outside_work).map((x) => html.lastIndexOf(`${x.id}-`));
  return { html, vida, folders };
};

for (const at of ['home', 'board'] as const)
  for (const [name, order] of [
    ['Empresa, Freelance, Taller', [space('empresa'), space('freelance'), space('side'), space('vida', true)]],
    ['Taller first and Vida in the middle of the list', [space('side'), space('vida', true), space('empresa'), space('freelance')]],
  ] as const)
    it(`keeps Vida after every folder in ${at}, with ${name} and 21 projects in Taller`, () => {
      const { html, vida, folders } = place([...order], [...many('empresa', 2), ...many('freelance', 3), ...many('side', 21), view('dia', 'vida')], at);
      expect(vida).toBeGreaterThan(0);
      for (const f of folders) expect(f).toBeGreaterThan(0), expect(f).toBeLessThan(vida);
      expect(html.match(/class="v-sec"/g)).toHaveLength(1);
      expect(html).toContain(`data-mode="${at === 'home' ? 'home' : 'nav'}"`);
    });

it('shows up to six rows of Vida on «Cómo va»', () => {
  expect(BLOCK_ROWS).toBe(6);
});
