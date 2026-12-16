import { flushSync } from 'react-dom';
import { flights, flip, seen, travel, type Rect } from './motion.ts';
import { update } from './store.ts';

/** Copies in the air and in the panel keep their `data-id`: only the real pieces are measured. */
export const cardEl = (id: string): HTMLElement | null => document.querySelector(`#board .card[data-id="${id}"]`);
export const inkEl = (id: string): HTMLElement | null => document.querySelector(`#ink-list > li[data-id="${id}"]`);
export const rowEl = (id: string): HTMLElement | null => document.querySelector(`#side .row[data-p="${id}"]`);
export const folderEl = (id: string): HTMLElement | null => document.querySelector(`#side h3[data-folder="${id}"]`);
export const visible = (el: HTMLElement | null | undefined): el is HTMLElement => !!el?.isConnected && !!el.offsetParent;
const pieces = () => document.querySelectorAll<HTMLElement>('#board .card, #ink-list > li, #side .row[data-p], #side .row.draft, #side h3[data-folder], #side .side-foot');

export interface Mover {
  id: string;
  tag?: string | undefined;
  hold?: number;
  from?: { rect: Rect; node: HTMLElement };
}

/** Every change goes through here, so every change moves the same way. */
export function commit(mutate: () => void, { movers = [], quick = false }: { movers?: Mover[]; quick?: boolean } = {}): void {
  const trips = quick
    ? []
    : movers.flatMap((mover) => {
        const el = cardEl(mover.id);
        const from = mover.from ?? (visible(el) ? { rect: seen(el), node: el.cloneNode(true) as HTMLElement } : null);
        return from ? [{ ...mover, from }] : [];
      });
  const flying = new Set(trips.map((t) => t.id));
  flip(pieces(), () => flushSync(() => update(mutate)), { skip: (el) => el.classList.contains('card') && flying.has(el.dataset.id!) });
  if (quick) for (const { id } of movers) flights.get(id)?.end();
  for (const { id, tag, hold = 0, from } of trips) {
    const el = cardEl(id);
    if (visible(el)) travel(id, { tag, hold, from, grab: true, toEl: el });
    else flights.get(id)?.end();
  }
}
