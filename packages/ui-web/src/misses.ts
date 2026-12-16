import { reading } from './store.ts';
import { api, linked } from './sync.ts';

/** How long the text must stay the same, with nothing found, before it counts as a search. */
const SETTLE_MS = 2000;
let timer: ReturnType<typeof setTimeout> | undefined;
let last = '';

/**
 * A search of the app that found nothing, noted on the board a moment after he stops typing: the text only, to know
 * later what the search lacks. Never on the way of what he does: a failure is forgotten.
 */
export function noteMiss(text: string, nothing: boolean): void {
  clearTimeout(timer);
  const q = text.replace(/\s+/g, ' ').trim();
  if (!nothing || q.length < 2 || q === last) return;
  timer = setTimeout(() => {
    if (!linked() || reading()) return;
    last = q;
    void api().addSearchMiss({ text: q.slice(0, 200), from: 'app' }).catch(() => {});
  }, SETTLE_MS);
}
