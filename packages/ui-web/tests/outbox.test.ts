import { ApiError, UnreachableError } from '@task-board/core';
import { beforeEach, expect, it } from 'vitest';

// Round 7: what the box keeps on this computer while the board does not answer, and how it leaves.
const kept = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  },
});
const { drop, heldCount, hold, sendHeld } = await import('../src/outbox.ts');
type HeldTask = Parameters<typeof hold>[0];

const task = (id: string, extra: Partial<HeldTask> = {}): HeldTask => ({ id, project: 'code', title: `Tarea ${id}`, first: true, ...extra }) as HeldTask;
const board = (answer: (input: HeldTask) => void | Error) => {
  const got: HeldTask[] = [];
  return {
    got,
    sender: {
      inbox: () => 'inbox',
      create: async (input: HeldTask) => {
        const out = answer(input);
        if (out) throw out;
        got.push(input);
      },
    },
  };
};

beforeEach(() => kept.clear());

it('sends them in the order they were written, and forgets them', async () => {
  hold(task('a'));
  hold(task('b'));
  hold(task('c'));
  const b = board(() => {});
  expect(await sendHeld(b.sender)).toBe(3);
  expect(b.got.map((x) => x.id)).toEqual(['a', 'b', 'c']);
  expect(heldCount()).toBe(0);
});

it('stops at the first that cannot reach the board, so the order holds for next time', async () => {
  hold(task('a'));
  hold(task('b'));
  hold(task('c'));
  const b = board((x) => (x.id === 'b' ? new UnreachableError('http://board') : undefined));
  expect(await sendHeld(b.sender)).toBe(1);
  expect(heldCount()).toBe(2);
  const again = board(() => {});
  await sendHeld(again.sender);
  expect(again.got.map((x) => x.id)).toEqual(['b', 'c']);
});

it('waits when the board fails on its side', async () => {
  hold(task('a'));
  expect(await sendHeld(board(() => new ApiError(503, 'unavailable', 'x')).sender)).toBe(0);
  expect(heldCount()).toBe(1);
});

it('one the board already has is not made twice', async () => {
  hold(task('a'));
  const b = board(() => new ApiError(409, 'duplicate', 'x'));
  expect(await sendHeld(b.sender)).toBe(1);
  expect(heldCount()).toBe(0);
});

it('one whose project is gone goes to «Por ordenar», plain', async () => {
  hold(task('a', { status: 'Hecho', labels: ['x'] } as Partial<HeldTask>));
  const b = board((x) => (x.project === 'code' ? new ApiError(404, 'not_found', 'x') : undefined));
  expect(await sendHeld(b.sender)).toBe(1);
  expect(b.got).toEqual([{ id: 'a', project: 'inbox', title: 'Tarea a', first: true }]);
});

it('holding the same one twice keeps one; one that arrived late leaves the list', () => {
  hold(task('a'));
  hold(task('a'));
  hold(task('b'));
  expect(heldCount()).toBe(2);
  drop('a');
  expect(heldCount()).toBe(1);
});
