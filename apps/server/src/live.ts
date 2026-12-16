import { eventFor, eventsSince, lastSeq, type Caller, type EventRow, type Store } from '@task-board/db';
import type { Context } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { Home } from './home.ts';

const HEARTBEAT_MS = 25_000;
const MAX_BACKLOG = 5000;

/**
 * Live changes. The client asks from the last number it saw; when the gap is too big, or the
 * server has a restored copy with smaller numbers, it gets `reset` and loads everything again.
 */
export function liveEvents(context: Context, store: Store, home: Home, caller: Caller, since: number, stopped: AbortSignal): Response {
  return streamSSE(context, async (stream) => {
    let cursor = since;
    let wake = () => {};
    let waiting = false;
    const poke = () => {
      waiting = true;
      wake();
    };
    const off = store.onEvents(poke);
    // Where the board lives travels apart from the changes: a closed home has none, and its devices must hear where it went.
    let moved = false;
    const offHome = home.onChange(() => {
      moved = true;
      poke();
    });
    stream.onAbort(poke);
    stopped.addEventListener('abort', poke);

    const last = store.read(caller, lastSeq);
    if (cursor > last || last - cursor > MAX_BACKLOG) {
      cursor = last;
      await stream.writeSSE({ event: 'reset', id: String(last), data: JSON.stringify({ seq: last, home: home.block() }) });
    } else {
      await stream.writeSSE({ event: 'ready', data: JSON.stringify({ seq: last, home: home.block() }) });
    }
    try {
      while (!stream.aborted && !stopped.aborted) {
        waiting = false;
        if (!store.tokenAlive(caller.tokenId)) break;
        if (moved) {
          moved = false;
          await stream.writeSSE({ event: 'home', data: JSON.stringify(home.block()) });
        }
        const rows = store.read(caller, (c) => eventsSince(c, cursor, 500));
        for (const { seq, event } of store.read(caller, (c) => rows.map((row: EventRow) => ({ seq: row.seq, event: eventFor(c, row) })))) {
          cursor = seq;
          if (event) await stream.writeSSE({ event: 'change', id: String(seq), data: JSON.stringify(event) });
        }
        if (rows.length === 500 || waiting) continue;
        const woken = await new Promise<boolean>((resolve) => {
          const timer = setTimeout(() => resolve(false), HEARTBEAT_MS);
          wake = () => {
            clearTimeout(timer);
            resolve(true);
          };
        });
        if (!woken) await stream.writeSSE({ event: 'ping', data: '' });
      }
    } finally {
      off();
      offHome();
      stopped.removeEventListener('abort', poke);
    }
  });
}
