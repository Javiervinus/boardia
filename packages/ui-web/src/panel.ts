import { flushSync } from 'react-dom';
import { onlyJira, viewOf, where } from './derive.ts';
import { closePopup, showMenu, type Place } from './menu.ts';
import { reduced } from './motion.ts';
import { platform } from './platform/index.ts';
import { S, saveLane, update, type LaneView } from './store.ts';
import { s } from './strings/index.ts';

/**
 * The Jira block is a panel of the window: folded, at his height or full, at the bottom or on top. A divider gives it
 * room, its header carries it, and each computer keeps how he left it. Times and limits: DECISIONS, round 9.
 */

/** One curve for all of it: it leaves fast and settles. */
export const CURVE = 'cubic-bezier(.2, .8, .2, 1)';
const T = { fold: 200, full: 240, aside: 160, back: 200, backDelay: 40, swap: 260, settle: 200, fade: 120 } as const;
/** The usual height, as a share of the board. */
export const USUAL = 0.37;
/** What always stays for his own tasks: 160 px, the divider and the margins. */
const KEEP = 178;
/** The arrows on the divider move it this much. */
export const STEP = 24;
/** The header is carried from this far, so its buttons keep their click. */
const LIFT_AT = 4;
/** Pulled this far under its smallest, it folds. */
const FOLD_PAST = 48;

const sheet = () => document.querySelector<HTMLElement>('#board .sheet');
const lane = () => document.querySelector<HTMLElement>('#board .sheet > .lane');
const cols = () => document.querySelector<HTMLElement>('#board .sheet > .cols');
const divider = () => document.querySelector<HTMLElement>('#board .sheet > .l-div');
const root = document.documentElement;
const clamp = (n: number, min: number, max: number) => Math.min(Math.max(n, min), max);

/** The block is on the board as a panel: with «Ver solo» on the Jira project it is the board, and none of this applies. */
const on = (): boolean => !!lane() && !onlyJira();

/** Each change is his, so it is kept on this computer. */
function change(next: Partial<LaneView>): void {
  flushSync(() => update(() => (S.lane = { ...S.lane, ...next })));
  saveLane();
  syncBar();
}

/** With less motion everything changes in its place, and only the block appears. */
const fade = (el: HTMLElement | null) => el?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: T.fade, easing: 'linear' });

/** Fold, unfold and the usual height: the block and his tasks change together. */
function morph(next: Partial<LaneView>): void {
  const l0 = lane();
  const c = cols();
  const h0 = l0?.offsetHeight ?? 0;
  const c0 = c?.offsetHeight ?? 0;
  change(next);
  const l = lane();
  if (!l) return;
  if (reduced()) return void fade(l);
  const h1 = l.offsetHeight;
  if (h0 === h1) return;
  const k = { duration: T.fold, easing: CURVE };
  l.animate([{ height: `${h0}px`, maxHeight: 'none' }, { height: `${h1}px`, maxHeight: 'none' }], k);
  if (c?.offsetParent) c.animate([{ flexBasis: `${c0}px`, flexGrow: 0, minHeight: 0 }, { flexBasis: `${c.offsetHeight}px`, flexGrow: 0, minHeight: 0 }], k);
}

/** Folding also works with «Ver solo» on the Jira project, as before. */
export function setFolded(folded: boolean): void {
  if (isFull() || S.lane.folded === folded || !lane()) return;
  morph({ folded });
}
export function resetHeight(): void {
  if (S.lane.full || !on() || (S.lane.height === null && !S.lane.folded)) return;
  morph({ height: null, folded: false });
}

interface Bounds {
  min: number;
  max: number;
  head: number;
  /** The height of the board. */
  whole: number;
}
/**
 * Smallest: the header and the first row of cards, whole. Largest: all it has, and never less than 178 px for his tasks.
 * Measured with the block open, even when it is folded.
 */
function bounds(l: HTMLElement): Bounds {
  const live = l.dataset.live;
  l.dataset.live = 'open';
  const scroll = l.querySelector<HTMLElement>('.l-scroll')!;
  const head = l.querySelector<HTMLElement>('.l-head')!.offsetHeight;
  const top = l.getBoundingClientRect().top;
  const first = l.querySelector<HTMLElement>('.l-cell:not([hidden]) > li');
  let min = head + 96;
  if (first) {
    const row = first.parentElement!.dataset.sw;
    const firsts = [...l.querySelectorAll<HTMLElement>(`.l-cell[data-sw="${row}"]:not([hidden]) > li:first-child`)];
    min = Math.ceil(Math.max(...firsts.map((x) => x.getBoundingClientRect().bottom)) - top + scroll.scrollTop + 8);
  }
  const whole = sheet()!.clientHeight;
  const max = Math.max(head + 40, Math.min(head + scroll.scrollHeight, whole - KEEP));
  if (live === undefined) delete l.dataset.live;
  else l.dataset.live = live;
  return { min: Math.min(min, max), max, head, whole };
}
const share = (px: number, b: Bounds) => px / b.whole;

/** The divider. Between the limits the block follows the pointer in every frame, with no animation. */
let size: { y0: number; b: Bounds; h0: number; moved: boolean; was: string; folded: boolean; px: number | null } | null = null;
export function beginSize(y: number): boolean {
  const l = lane();
  if (size || lift || S.lane.full || !on() || !l) return false;
  for (const a of l.getAnimations()) a.finish();
  const b = bounds(l);
  size = { y0: y, b, h0: S.lane.folded ? b.head : l.offsetHeight, moved: false, was: l.style.getPropertyValue('--lh'), folded: S.lane.folded, px: null };
  root.classList.add('l-sizing');
  return true;
}
export function moveSize(y: number): void {
  const l = lane();
  if (!size || !l) return;
  const raw = size.h0 + (S.lane.place === 'bottom' ? size.y0 - y : y - size.y0);
  size.moved ||= Math.abs(y - size.y0) >= 1;
  if (raw < size.b.min - FOLD_PAST) {
    size.folded = true;
    l.dataset.live = 'shut';
    return;
  }
  size.folded = false;
  l.dataset.live = 'open';
  size.px = clamp(raw, size.b.min, size.b.max);
  l.style.setProperty('--lh', `${(share(size.px, size.b) * 100).toFixed(3)}%`);
}
/** Written once, when he lets go. Folded past the smallest, it keeps the height it had. */
export function endSize(): void {
  if (!size) return;
  const z = size;
  size = null;
  root.classList.remove('l-sizing');
  const l = lane();
  if (l) {
    delete l.dataset.live;
    if (z.was) l.style.setProperty('--lh', z.was);
    else l.style.removeProperty('--lh');
  }
  if (!z.moved) return;
  change(z.folded || z.px === null ? { folded: true } : { folded: false, height: share(z.px, z.b) });
}

/** The keyboard, as on the divider of a window: arrows of 24 px, Home and End to its limits. */
export function stepSize(px: number): void {
  const l = lane();
  if (S.lane.full || !on() || !l) return;
  const b = bounds(l);
  if (S.lane.folded) {
    if (px > 0) change({ folded: false, height: share(b.min, b) });
    return;
  }
  const now = l.offsetHeight;
  if (now + px < b.min) change(now <= b.min + 1 ? { folded: true } : { height: share(b.min, b) });
  else change({ height: share(Math.min(now + px, b.max), b) });
}
export function sizeTo(end: boolean): void {
  const l = lane();
  if (S.lane.full || !on() || !l) return;
  const b = bounds(l);
  change({ folded: false, height: share(end ? b.max : b.min, b) });
}

/** For the screen reader: 0 folded, and the share of the board it takes. */
export function sizeValue(): { now: number; text: string } {
  const { folded, height } = S.lane;
  const n = Math.round((height ?? USUAL) * 100);
  const p = s.jira.panel;
  return { now: folded ? 0 : n, text: folded ? p.folded : height === null ? p.usual(n) : p.mine(n) };
}

/** Carrying it: it rises a little and a line says where it lands. The middle of the block against the middle of the board. */
let lift: { y0: number; to: LaneView['place']; lo: number; hi: number; mid: number; c: number; dy: number } | null = null;
let liftedAt = 0;
export const lifting = (): boolean => !!lift;
/** The click that ends a carry is not a click. */
export const justLifted = (): boolean => performance.now() - liftedAt < 80;

function mark(to: LaneView['place'] | null): void {
  const line = sheet()?.querySelector<HTMLElement>('.l-drop');
  if (!line) return;
  const shown = !!to && to !== S.lane.place;
  line.toggleAttribute('data-on', shown);
  if (!shown) return;
  line.style.left = `${12 + (document.getElementById('board')?.scrollLeft ?? 0)}px`;
  line.style.top = to === 'top' ? '1px' : `${sheet()!.clientHeight - 7}px`;
}
function beginLift(y: number): boolean {
  const l = lane();
  const sh = sheet();
  if (lift || size || S.lane.full || !on() || !l || !sh) return false;
  closePopup();
  for (const a of l.getAnimations()) a.finish();
  const r = l.getBoundingClientRect();
  const q = sh.getBoundingClientRect();
  lift = { y0: y, to: S.lane.place, lo: q.top - r.top + 2, hi: q.bottom - r.bottom - 2, mid: q.top + q.height / 2, c: r.top + r.height / 2, dy: 0 };
  l.dataset.lift = '';
  sh.dataset.lifting = '';
  root.classList.add('l-grabbing');
  return true;
}
function moveLift(y: number): void {
  const l = lane();
  if (!lift || !l) return;
  lift.dy = clamp(y - lift.y0, lift.lo, lift.hi);
  l.style.translate = `0 ${lift.dy}px`;
  const to = lift.c + lift.dy < lift.mid ? 'top' : 'bottom';
  if (to !== lift.to) {
    lift.to = to;
    mark(to);
  }
}
/** Let go on the other side, it swaps places; on its own side, or with Esc, it goes back. */
export function endLift(cancel = false): void {
  if (!lift) return;
  const z = lift;
  lift = null;
  liftedAt = performance.now();
  mark(null);
  delete sheet()?.dataset.lifting;
  root.classList.remove('l-grabbing');
  if (!cancel && z.to !== S.lane.place) return moveTo(z.to);
  const l = lane();
  if (!l) return;
  l.style.translate = '';
  delete l.dataset.lift;
  if (z.dy && !reduced()) l.animate([{ translate: `0 ${z.dy}px` }, { translate: '0 0' }], { duration: T.settle, easing: CURVE });
}

/** From the header: past 4 px it is carried; before that, its buttons keep the click. */
export function headDown(e: PointerEvent): void {
  const t = e.target as Element;
  if (e.button !== 0 || !e.isPrimary || t.closest('button, a, input') || S.lane.full || !on()) return;
  const x0 = e.clientX;
  const y0 = e.clientY;
  let carried = false;
  const stop = () => {
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', up);
    removeEventListener('pointercancel', up);
  };
  const move = (ev: PointerEvent) => {
    if (!carried) {
      if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < LIFT_AT) return;
      carried = beginLift(y0);
      if (!carried) return stop();
    }
    moveLift(ev.clientY);
  };
  const up = (ev: PointerEvent) => {
    stop();
    if (carried) endLift(ev.type === 'pointercancel');
  };
  addEventListener('pointermove', move);
  addEventListener('pointerup', up);
  addEventListener('pointercancel', up);
}

/** The swap: the block, the divider and his tasks go from where they were to their new place. Nothing else moves. */
export function moveTo(place: LaneView['place']): void {
  const l = lane();
  if (!l || S.lane.full || !on()) return;
  const lifted = l.hasAttribute('data-lift');
  if (place === S.lane.place && !lifted) return;
  const parts = [l, cols(), divider()].filter((x): x is HTMLElement => !!x && !!x.offsetParent);
  const before = new Map(parts.map((x) => [x, x.getBoundingClientRect().top]));
  l.style.translate = '';
  l.dataset.land = '';
  delete l.dataset.lift;
  change({ place });
  if (reduced()) {
    delete l.dataset.land;
    return void fade(lane());
  }
  for (const x of parts) {
    const dy = before.get(x)! - x.getBoundingClientRect().top;
    if (Math.abs(dy) > 0.5) x.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: T.swap, easing: CURVE });
  }
  setTimeout(() => delete l.dataset.land, T.swap);
}

/** His tasks, as a still copy out of the flow, so the block grows without pushing them. */
function aside(c: HTMLElement): void {
  const r = c.getBoundingClientRect();
  const sr = sheet()!.getBoundingClientRect();
  c.classList.add('l-aside');
  Object.assign(c.style, { left: `${r.left - sr.left}px`, top: `${r.top - sr.top}px`, width: `${r.width}px`, height: `${r.height}px` });
}
function inFlow(c: HTMLElement): void {
  c.classList.remove('l-aside');
  for (const k of ['left', 'top', 'width', 'height'] as const) c.style[k] = '';
}

/** Full: it fills the board, and his tasks step aside. Back leaves it as it was: place, height and folded. */
let turning = false;
export function setFull(full: boolean): void {
  const l0 = lane();
  const c = cols();
  const sh = sheet();
  if (full === S.lane.full || turning || !on() || !l0 || !c || !sh) return;
  closePopup();
  endLift(true);
  const low = S.lane.place === 'bottom';
  const h0 = l0.offsetHeight;
  const focused = !!document.activeElement?.closest('#board .l-tools');
  if (full && !reduced()) aside(c);
  change({ full });
  const l = lane();
  if (!l) return inFlow(c);
  // «Ver completo» becomes «Volver» in its place: the focus stays on it.
  if (focused) l.querySelector<HTMLElement>('[data-tool="full"]')?.focus({ preventScroll: true });
  if (reduced()) return void fade(l);
  const h1 = l.offsetHeight;
  const away = `translateY(${low ? -12 : 12}px)`;
  if (full) {
    const a = c.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: away }], { duration: T.aside, easing: CURVE, fill: 'forwards' });
    a.onfinish = () => {
      inFlow(c);
      a.cancel();
    };
  } else {
    aside(c);
    sh.dataset.busy = '';
    c.animate([{ opacity: 0, transform: away }, { opacity: 1, transform: 'none' }], { duration: T.back, delay: T.backDelay, easing: CURVE, fill: 'backwards' });
  }
  turning = true;
  const frame = (h: number) => ({ height: `${h}px`, flexGrow: 0, flexShrink: 0, maxHeight: 'none', marginTop: low ? 'auto' : '2px' });
  const grow = l.animate([frame(h0), frame(h1)], { duration: T.full, easing: CURVE });
  const done = () => {
    turning = false;
    if (full) return;
    inFlow(c);
    delete sh.dataset.busy;
  };
  grow.onfinish = done;
  grow.oncancel = done;
}
export const isFull = (): boolean => S.lane.full && on();

/** «…» and a right click on the header: the same, in words, for the keyboard and for whoever does not drag. */
export function panelMenu(at: Place): void {
  const { full, place, folded, height } = S.lane;
  const p = s.jira.panel;
  const top = place === 'top';
  showMenu(
    at,
    [
      { name: top ? p.down : p.up, disabled: full, run: () => moveTo(top ? 'bottom' : 'top') },
      full ? { name: p.back, hint: 'Esc', run: () => setFull(false) } : { name: p.full, run: () => setFull(true) },
      { name: folded ? p.unfold : p.fold, disabled: full, run: () => setFolded(!folded) },
      null,
      { name: p.reset, disabled: full || (height === null && !folded), run: resetHeight },
    ],
    true,
  );
}

/** The menu bar of the Mac, «Visualización»: the two states with a check, off where they do nothing. */
let said = '';
export function syncBar(): void {
  if (!platform.laneBar) return;
  const name = viewOf(S.jira?.project_id)?.project.name ?? 'Jira';
  const can = where() === 'board' && on();
  const state = { full: s.jira.panel.barFull(name), top: s.jira.panel.barTop(name), isFull: can && S.lane.full, isTop: can && S.lane.place === 'top', canFull: can, canTop: can && !S.lane.full };
  const key = JSON.stringify(state);
  if (key === said) return;
  said = key;
  platform.laneBar(state);
}
/** An order from that menu. The system already turned its check: it is said again either way. */
export function fromBar(id: string): void {
  if (id === 'lane-full') setFull(!S.lane.full);
  else if (id === 'lane-top') moveTo(S.lane.place === 'top' ? 'bottom' : 'top');
  said = '';
  syncBar();
}
