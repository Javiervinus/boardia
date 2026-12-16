import { MS, SPRING } from '@task-board/tokens';
import { flushSync } from 'react-dom';
import { jiraHint, moveCard } from './actions.ts';
import { landChip, moveChip, showChip } from './chip.ts';
import { cardEl, commit, rowEl } from './commit.ts';
import { external, taskOf } from './derive.ts';
import { moveTo } from './list.ts';
import { closePopup } from './menu.ts';
import { Air, flights, flip, rectOf, reduced, run, seen, Spring, still, take, travel, type Rect } from './motion.ts';
import { group, light, listenToList, rowAt } from './sideDrag.ts';
import { S, update, type Slot } from './store.ts';
import { s } from './strings/index.ts';
import { denied, hands } from './sync.ts';

/**
 * The slot shows where it lands, neighbours make room, the card keeps the speed of the hand.
 * A card that is travelling can be caught: it stops under the hand and is dragged like any other.
 */
interface Drag {
  id: string;
  air: Air;
  full: Rect;
  /** Where the hand holds it, as a part of its size. */
  fx: number;
  fy: number;
  x: number;
  y: number;
  vx: number;
  speed: [number, number];
  at: number;
  home: Slot;
  /** Over the list the card becomes small, so the project under it can be read. */
  chip: boolean;
}
let drag: Drag | null = null;
let press: { id: string; el: HTMLElement; x: number; y: number; pointer: number } | null = null;
/** A card of Jira gives a little under the hand, and goes back. */
let tug: { id: string; el: HTMLElement; x: Spring; y: Spring } | null = null;
let letGo = 0;
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
const cards = () => document.querySelectorAll<HTMLElement>('#board .card');
const hold = ({ air, x, y, fx, fy }: Drag) => {
  air.s.x.x = x - fx * air.s.w.x;
  air.s.y.x = y - fy * air.s.h.x;
  air.draw();
};

export const dragging = (): boolean => drag !== null || tug !== null;
/** The click that comes with letting a card go is not a click. */
export const justDragged = (): boolean => performance.now() - letGo < 50;

const give = (d: number, most: number) => Math.sign(d) * most * (1 - Math.exp(-Math.abs(d) / 60));
const shift = ({ el, x, y }: NonNullable<typeof tug>) => (el.style.transform = `translate(${x.x}px,${y.x}px)`);

function tugBack(hint: boolean): void {
  const t = tug!;
  tug = null;
  letGo = performance.now();
  run({
    step(dt) {
      t.x.step(dt);
      t.y.step(dt);
      shift(t);
      if (!t.x.rest(0.2) || !t.y.rest(0.2)) return;
      t.el.style.transform = '';
      return false;
    },
  });
  if (hint) jiraHint(t.id);
}

function start(): void {
  const { id, el, x, y, pointer } = press!;
  const task = taskOf(id);
  if (task && external(task) && !flights.has(id)) return void (tug = { id, el, x: new Spring(0, SPRING.hand), y: new Spring(0, SPRING.hand) });
  if (!task || external(task) || denied()) return void (press = null);
  const full = rectOf(el);
  const air = take(id) ?? new Air(seen(el), el);
  still(el);
  const r = air.rect();
  air.tag(undefined);
  air.g.classList.remove('catch');
  air.s.w.to = full.w;
  air.s.h.to = full.h;
  const list = el.parentElement!;
  const home: Slot = { id, status: list.dataset.col!, index: [...list.querySelectorAll(':scope > .card')].indexOf(el), height: full.h };
  const d: Drag = { id, air, full, fx: clamp((x - r.x) / r.w, 0, 1), fy: clamp((y - r.y) / r.h, 0, 1), x, y, vx: 0, speed: [0, 0], at: performance.now(), home, chip: false };
  drag = d;
  hands.drag = true;
  flushSync(() => update(() => (S.slot = home)));
  document.documentElement.classList.add('dragging');
  try {
    document.getElementById('window')!.setPointerCapture(pointer);
  } catch {
    // The pointer is already gone: the release comes next.
  }
  run({
    step(dt) {
      if (drag !== d) return false;
      const { tilt, w, h } = air.s;
      tilt.to = reduced() ? 0 : clamp(d.vx / 260, -2.6, 2.6);
      d.vx *= 0.9;
      tilt.step(dt);
      w.step(dt);
      h.step(dt);
      air.show(Math.min(1, air.face + (dt * 1000) / MS.short));
      air.veil = Math.min(1, air.veil + (dt * 1000) / MS.short);
      hold(d);
    },
  });
}

/** Over a project of the list, what is in the hand goes to it. */
function overList(d: Drag, x: number, y: number): boolean {
  const to = taskOf(d.id)?.parent ? null : rowAt(x, y);
  light(to);
  if (!!to !== d.chip) {
    d.chip = !!to;
    d.air.g.classList.toggle('away', d.chip);
    const ids = group(d.id);
    if (d.chip) showChip(ids.length > 1 ? s.sort.chosen(ids.length) : taskOf(d.id)!.title, d.air.g.querySelector('.logo'), x, y);
    else landChip(null);
  }
  if (to) Object.assign(d, { x, y, at: performance.now(), vx: 0, speed: [0, 0] });
  moveChip(x, y);
  return !!to;
}

function move(x: number, y: number): void {
  const d = drag!;
  if (overList(d, x, y)) return;
  const now = performance.now();
  const dt = Math.max(1, now - d.at) / 1000;
  d.speed = [(x - d.x) / dt, (y - d.y) / dt];
  d.vx = d.vx * 0.6 + d.speed[0] * 0.4;
  Object.assign(d, { x, y, at: now });
  const top = y - d.fy * d.full.h + 18;
  const middle = x - d.fx * d.full.w + Math.min(d.full.w / 2, 110);
  const lists = [...document.querySelectorAll<HTMLElement>('#board.on ul[data-col]')];
  const list =
    lists.find((l) => {
      const b = l.closest('.col')!.getBoundingClientRect();
      return middle > b.left - 6 && middle < b.right + 6;
    }) ?? lists.find((l) => l.dataset.col === S.slot!.status);
  if (!list) return;
  const near = [...list.querySelectorAll(':scope > .card')];
  let index = near.findIndex((k) => {
    const b = rectOf(k);
    return top < b.y + b.h / 2;
  });
  if (index < 0) index = near.length;
  if (S.slot!.status === list.dataset.col && S.slot!.index === index) return;
  flip(cards(), () => flushSync(() => update(() => (S.slot = { ...S.slot!, status: list.dataset.col!, index }))), { spring: SPRING.quick });
}

export function release(cancel = false): void {
  const goal = drag && S.over;
  const kept = cancel;
  press = null;
  if (tug) return tugBack(!cancel);
  const d = drag;
  if (!d) return;
  const slot = S.slot!;
  drag = null;
  hands.drag = false;
  letGo = performance.now();
  document.documentElement.classList.remove('dragging');
  const speed: [number, number] = cancel || performance.now() - d.at > 60 ? [0, 0] : [clamp(d.speed[0], -2400, 2400), clamp(d.speed[1], -2400, 2400)];
  const near = [...document.querySelectorAll<HTMLElement>(`#board ul[data-col="${slot.status}"] > .card`)];
  const to = S.statuses.find((x) => x.id === slot.status);
  const before = near[slot.index]?.dataset.id;
  const after = before ? undefined : near.at(-1)?.dataset.id;
  S.slot = null;
  S.over = null;
  if (d.chip) {
    d.air.g.classList.remove('away');
    landChip(goal && !cancel ? rowEl(goal) : null);
  }
  const ids = group(d.id);
  if (goal) cancel = true;
  const same = d.home.status === slot.status && d.home.index === slot.index;
  if (cancel || same || !to || !taskOf(d.id)) commit(() => {});
  else moveCard(d.id, to.category, { fly: false, ...(before ? { before } : after ? { after } : {}) });
  // Nothing to say to the server still needs the space closed.
  if (!cardEl(d.id)) commit(() => {});
  const el = cardEl(d.id);
  if (el?.offsetParent) travel(d.id, { from: { air: d.air, v: speed }, toEl: el, spring: SPRING.hand, grab: true });
  else d.air.g.remove();
  if (goal && !kept) void moveTo(ids, goal);
}

export function listenToHands(): void {
  listenToList();
  document.addEventListener('pointerdown', (e) => {
    if (e.button || press || !e.isPrimary) return;
    const target = e.target as Element;
    const caught = flights.get(target.closest<HTMLElement>('.ghost.catch')?.dataset.id ?? '');
    const el = caught ? caught.toEl : target.closest<HTMLElement>('#board .card');
    if (!el || (!caught && target.closest('button'))) return;
    press = { id: el.dataset.id!, el, x: e.clientX, y: e.clientY, pointer: e.pointerId };
    if (!caught) return;
    e.preventDefault();
    closePopup();
    start();
  });
  document.addEventListener('pointermove', (e) => {
    hands.movedAt = performance.now();
    hands.overCard = !!(e.target as Element).closest?.('.card, .ink-item');
    if (!press || e.pointerId !== press.pointer) return;
    // Something else drew the board again during the press.
    if (!drag && !press.el.isConnected) return void (press = tug = null);
    if (tug) {
      if (reduced()) return;
      tug.x.x = give(e.clientX - press.x, 14);
      tug.y.x = give(e.clientY - press.y, 4);
      return void shift(tug);
    }
    if (!drag && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 4) start();
    if (drag) move(e.clientX, e.clientY);
  });
  document.addEventListener('pointerup', () => press && release());
  document.addEventListener('pointercancel', () => press && release(true));
}
