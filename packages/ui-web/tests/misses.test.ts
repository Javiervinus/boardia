import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const sent: unknown[] = [];
let offline = false;
vi.mock('../src/sync.ts', () => ({ linked: () => true, api: () => ({ addSearchMiss: async (body: unknown) => void sent.push(body) }) }));
vi.mock('../src/store.ts', () => ({ reading: () => offline }));
const { noteMiss } = await import('../src/misses.ts');

beforeEach(() => {
  vi.useFakeTimers();
  sent.length = 0;
  offline = false;
});
afterEach(() => vi.useRealTimers());

it('notes a search of the app once he stops typing and it still finds nothing', () => {
  noteMiss('vue', true);
  vi.advanceTimersByTime(500);
  noteMiss('vuelos  a   Quito ', true);
  vi.advanceTimersByTime(2000);
  expect(sent).toEqual([{ text: 'vuelos a Quito', from: 'app' }]);
  // The same text again is not another search.
  noteMiss('vuelos a Quito', true);
  vi.advanceTimersByTime(2000);
  expect(sent).toHaveLength(1);
});

it('forgets it when something was found, it is too short or the board cannot be written', () => {
  noteMiss('pasajes', true);
  noteMiss('pasajes de', false);
  noteMiss('x', true);
  vi.advanceTimersByTime(3000);
  offline = true;
  noteMiss('maletas', true);
  vi.advanceTimersByTime(3000);
  expect(sent).toEqual([]);
});
