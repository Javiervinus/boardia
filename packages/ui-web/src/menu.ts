import type { ReactNode } from 'react';
import { platform, type MenuItems } from './platform/index.ts';

export type Place = { left: number; top: number; right: number; bottom: number };

interface Open {
  id: number;
  at: Place;
  back: HTMLElement | null;
  /** Opened with the keyboard: it is just there. */
  still: boolean;
  /** Its right edge goes with what opened it. */
  end: boolean;
  /** Next to it, not under it. */
  side?: boolean | undefined;
  /** Where the focus goes after it, when it is there. */
  next?: (() => HTMLElement | null) | undefined;
  closed?: (() => void) | undefined;
}
export type Popup = Open & ({ kind: 'menu'; items: MenuItems; head?: string | undefined; tag?: string | undefined } | { kind: 'panel'; label: string; content: (close: () => void) => ReactNode });

let current: Popup | null = null;
/** A menu that just closed, while it fades. */
let leaving: Popup | null = null;
let shut: { el: HTMLElement | null; at: number } = { el: null, at: 0 };
let count = 0;
let byKey = false;
let pressed: HTMLElement | null = null;
const listeners = new Set<() => void>();
addEventListener(
  'keydown',
  () => {
    byKey = true;
    pressed = null;
  },
  true,
);
addEventListener('pointerdown', () => (byKey = false), true);

const set = (next: Popup | null) => {
  const last = current;
  current = next;
  if (last?.kind === 'menu' && last !== next) {
    leaving = last;
    shut = { el: last.back, at: performance.now() };
  }
  for (const run of listeners) run();
  if (last && last !== next) last.closed?.();
};
let back: HTMLElement | null = null;
function base(at: Place, end = false): Open {
  const now = document.activeElement as HTMLElement | null;
  // A panel opened from a menu goes back to where the menu was opened.
  if (!now?.closest('.menu.sys')) back = now;
  return { id: ++count, at, back, end, still: byKey };
}

/** A plain list of options is the menu of the system. In a browser it is drawn like one. */
export function showMenu(at: Place, items: MenuItems, end = false): void {
  // Under a button at the end, its right edge goes with the button's; at the pointer (a point), it opens there.
  if (platform.popupMenu(items, { x: at.left, y: at.bottom + 4, right: end && at.right > at.left ? at.right : undefined })) return;
  set({ ...base(at, end), kind: 'menu', items });
}

/** A menu drawn like the one of the system, for choices the system cannot draw: a title, a second line, a second tap. */
export function showOwnMenu(at: Place, items: MenuItems, { head, tag, end = false, from }: { head?: string; tag?: string; end?: boolean; from?: HTMLElement | undefined } = {}): void {
  const open = base(at, end);
  // The focus goes back to what opened it, even when a click did not give it the focus.
  set({ ...open, back: from ?? open.back, kind: 'menu', items, head, tag });
}

/**
 * On the Mac a menu opens on the press: dragging to an option and letting go picks it, as in the menus of the system.
 * A quick click leaves it open, and a press on what opened it closes it. Returns false where the click opens it.
 */
export function pressToPick(e: { button: number; pointerType: string; clientX: number; clientY: number; currentTarget: HTMLElement }, open: () => void): boolean {
  if (platform.os !== 'mac' || e.button !== 0 || e.pointerType !== 'mouse') return false;
  const from = e.currentTarget;
  pressed = from;
  // The press outside may have closed it a moment ago.
  if ((current?.kind === 'menu' && current.back === from) || (shut.el === from && performance.now() - shut.at < 150)) {
    if (current) set(null);
    return true;
  }
  const start = { x: e.clientX, y: e.clientY, at: Date.now() };
  open();
  // The press keeps the focus where it is, and with it the browser sends no mouseup: the pointer says when it lets go.
  addEventListener(
    'pointerup',
    (up) => {
      const far = Math.hypot(up.clientX - start.x, up.clientY - start.y) > 4;
      if (!far && Date.now() - start.at < 300) return;
      const option = document.elementFromPoint(up.clientX, up.clientY)?.closest<HTMLElement>('.menu.sys [role^=menuitem]:not([data-disabled])');
      option?.click();
    },
    { once: true, capture: true },
  );
  return true;
}
/** The click that follows a press that already opened the menu does nothing more. */
export const pressedOpen = (el: HTMLElement): boolean => {
  const was = pressed === el;
  pressed = null;
  return was;
};

/** Our own pieces grow from what opened them. */
export function showPanel(at: Place, label: string, content: (close: () => void) => ReactNode, options: { end?: boolean; side?: boolean; next?: (() => HTMLElement | null) | undefined; closed?: () => void } = {}): void {
  set({ ...base(at, options.end), kind: 'panel', label, content, side: options.side, next: options.next, closed: options.closed });
}

export const closePopup = (): void => void (current && set(null));
export const popupOpen = (): boolean => current !== null;
export const lastInputWasKeyboard = (): boolean => byKey;
export const point = (x: number, y: number): Place => ({ left: x, right: x, top: y, bottom: y });
export const popups = {
  subscribe(run: () => void) {
    listeners.add(run);
    return () => void listeners.delete(run);
  },
  get: () => current,
  leaving: () => leaving,
  /** The fade is over. */
  gone(id: number) {
    if (leaving?.id !== id) return;
    leaving = null;
    for (const run of listeners) run();
  },
};
