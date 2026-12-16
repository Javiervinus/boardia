import { ApiError, UnreachableError, type Input } from '@task-board/core';

// Round 7: tasks written in the box while the board does not answer. Only on a computer that is not the one keeping
// the board. They wait here, on this computer, and leave in the order they were written once it answers again.
// Each one keeps the id it got when it was written: if it already arrived (the answer was lost on the way), the
// board says it has it, and it is not made twice.

export type HeldTask = Input<'createTask'> & { id: string };
interface Held {
  input: HeldTask;
  at: string;
}
const KEY = 'task-board.outbox';
const LOCK = 'task-board.outbox';

function read(): Held[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(list) ? list.filter((x) => x && typeof x.input?.id === 'string') : [];
  } catch {
    return [];
  }
}
function write(list: Held[]): void {
  if (list.length) localStorage.setItem(KEY, JSON.stringify(list));
  else localStorage.removeItem(KEY);
}

export const heldCount = (): number => read().length;

export function hold(input: HeldTask, at = new Date().toISOString()): void {
  const list = read().filter((x) => x.input.id !== input.id);
  write([...list, { input, at }]);
}

/** It arrived after all, before its turn came: it no longer waits. */
export const drop = (id: string): void => write(read().filter((x) => x.input.id !== id));

export interface Sender {
  create(input: HeldTask): Promise<unknown>;
  /** «Por ordenar» now: where one goes when its project is gone. */
  inbox(): string | undefined;
}

/** One window at a time sends them: the board window and the box share this computer's list. */
const alone = <T>(run: () => Promise<T>): Promise<T> => {
  const locks = (globalThis.navigator as Navigator | undefined)?.locks;
  return locks ? locks.request(LOCK, run) : run();
};

/**
 * Sends what waits, in order. It stops at the first that cannot reach the board, so the order holds for next time.
 * One the board refuses goes to «Por ordenar» instead; if that is refused too, it stays and the next ones go on.
 * Returns how many arrived.
 */
export function sendHeld(to: Sender): Promise<number> {
  if (!read().length) return Promise.resolve(0);
  return alone(async () => {
    let sent = 0;
    for (const item of read()) {
      const arrived = await sendOne(to, item.input);
      if (arrived === null) break;
      if (!arrived) continue;
      sent++;
      write(read().filter((x) => x.input.id !== item.input.id));
    }
    return sent;
  });
}

/** True when the board has it, false when it refused it, null when it could not be reached. */
async function sendOne(to: Sender, input: HeldTask): Promise<boolean | null> {
  try {
    await to.create(input);
    return true;
  } catch (error) {
    if (error instanceof UnreachableError) return null;
    if (!(error instanceof ApiError)) return null;
    if (error.code === 'duplicate') return true;
    if (error.status >= 500) return null;
    const inbox = to.inbox();
    if (!inbox || inbox === input.project) return false;
    try {
      const { status: _status, labels: _labels, ...plain } = input;
      await to.create({ ...plain, project: inbox });
      return true;
    } catch (again) {
      if (again instanceof ApiError && again.code === 'duplicate') return true;
      return again instanceof ApiError && again.status < 500 ? false : null;
    }
  }
}
