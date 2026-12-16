import { beforeEach, expect, it } from 'vitest';

// How the Jira block was left lives in the storage of this computer: here, a pretend one.
const kept = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  },
});

const { loadPrefs, saveLane, S } = await import('../src/store.ts');

const PREFS = 'task-board.view';
const LANE = 'task-board.lane';

beforeEach(() => {
  kept.clear();
  S.fold = new Set();
  S.lane = { place: 'bottom', height: null, folded: false, full: false };
});

it('opens at the bottom, at the usual height, when nothing was saved', () => {
  loadPrefs();
  expect(S.lane).toEqual({ place: 'bottom', height: null, folded: false, full: false });
  expect(kept.has(LANE)).toBe(false);
});

it('keeps the block folded when it was folded before it had a place of its own', () => {
  kept.set(PREFS, JSON.stringify({ pick: [], subs: false, fold: ['lane:p1', 'col:x'] }));
  loadPrefs();
  expect(S.lane.folded).toBe(true);
  expect([...S.fold]).toEqual(['col:x']);
  expect(JSON.parse(kept.get(LANE)!)).toEqual({ place: 'bottom', height: null, folded: true, full: false });
});

it('reads what this computer saved, and what it can not trust goes back to the usual', () => {
  kept.set(LANE, JSON.stringify({ place: 'top', height: 0.5, folded: true, full: true }));
  loadPrefs();
  expect(S.lane).toEqual({ place: 'top', height: 0.5, folded: true, full: true });
  kept.set(LANE, JSON.stringify({ place: 'left', height: 7, folded: 'yes', full: 1 }));
  loadPrefs();
  expect(S.lane).toEqual({ place: 'bottom', height: 0.95, folded: false, full: false });
  kept.set(LANE, '{not json');
  S.lane = { place: 'bottom', height: null, folded: false, full: false };
  loadPrefs();
  expect(S.lane).toEqual({ place: 'bottom', height: null, folded: false, full: false });
});

it('saves only the four things it shows, and the saved one wins over an old fold', () => {
  S.lane = { place: 'top', height: 0.42, folded: false, full: false };
  saveLane();
  kept.set(PREFS, JSON.stringify({ fold: ['lane:p1'] }));
  loadPrefs();
  expect(S.lane).toEqual({ place: 'top', height: 0.42, folded: false, full: false });
});
