import { SPRING } from '@task-board/tokens';
import { flushSync } from 'react-dom';
import { closing, opening } from './actions.ts';
import { cardEl, inkEl, rowEl, visible } from './commit.ts';
import { columns, taskOf } from './derive.ts';
import { closePopup, lastInputWasKeyboard } from './menu.ts';
import { copy, flip, reduced, run, Spring } from './motion.ts';
import { S, update } from './store.ts';
import { markSeen, skip } from './sync.ts';

/** The card itself grows into the panel, and can turn back at any moment. */
interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}
const spring = new Spring(0);
let from: (() => Box) | null = null;
let running = false;
const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const panel = () => document.getElementById('detail')!;

/** If it turns back halfway, it goes on from where it is: the old start fades into the new one. */
function turnBack(now: (() => Box) | null, part: (p: number) => number): (() => Box) | null {
  const old = from;
  const p0 = spring.x;
  if (!running || p0 < 0.02 || p0 > 0.98 || !old || !now) return running && p0 >= 0.02 && p0 <= 0.98 ? null : now;
  return () => {
    const a = old();
    const b = now();
    const k = clamp(part(spring.x) / part(p0));
    const mix = (f: keyof Box) => b[f] + (a[f] - b[f]) * k;
    return { left: mix('left'), top: mix('top'), width: mix('width'), height: mix('height') };
  };
}

/** With a card open the board shows whole columns, never half of one. */
export function colWidth(): void {
  const board = document.getElementById('board')!;
  const w = document.getElementById('main')!.clientWidth;
  if (!w) return;
  const all = columns().length || 1;
  const n = S.open ? Math.max(1, Math.floor((w - 476) / 240)) : all;
  const col = S.open ? Math.floor((w - 476) / n) - 12 : Math.max(216, Math.floor((w - 64) / all));
  board.style.setProperty('--col', `${col}px`);
  board.style.setProperty('--seen', `${n * col + (n - 1) * 12}px`);
}

function room(change: () => void): void {
  const go = () => {
    flushSync(() => update(change));
    colWidth();
  };
  if (S.view === 'board' && !lastInputWasKeyboard()) flip(document.querySelectorAll<HTMLElement>('#board .col, #board .lane'), go);
  else go();
}

export function openCard(id: string, { source, quick = lastInputWasKeyboard(), comment = false }: { source?: HTMLElement | null; quick?: boolean; comment?: boolean } = {}): void {
  const task = taskOf(id);
  if (!task) return;
  const was = S.open;
  skip();
  closePopup();
  const src = [source, inkEl(id), cardEl(id), rowEl(task.project_id)].find(visible);
  const rect = src?.getBoundingClientRect();
  const seed = src?.cloneNode(true) as HTMLElement | undefined;
  room(() => Object.assign(S, { open: id, panel: id, time: null, past: S.past?.id === id ? S.past : null }));
  const d = panel();
  if (was && spring.to === 1) {
    if (was !== id) d.querySelector('.d-scroll')?.scrollTo(0, 0);
  } else if (!rect || quick || reduced()) {
    spring.x = spring.to = 1;
    spring.v = 0;
    from = null;
    frame();
  } else {
    from = turnBack(() => rect, (p) => 1 - p);
    d.querySelector('.d-seed')?.remove();
    if (!src!.classList.contains('row')) {
      const node = copy(seed!, rect.width, 'd-seed');
      node.style.height = `${rect.height}px`;
      d.append(node);
    }
    spring.tune(SPRING.room);
    spring.to = 1;
    play();
  }
  const col = S.view === 'board' && cardEl(id)?.closest<HTMLElement>('.col');
  if (col) {
    const board = document.getElementById('board')!;
    const right = col.offsetLeft + col.offsetWidth + 12;
    const seen = board.clientWidth - 456;
    if (right - board.scrollLeft > seen) board.scrollTo({ left: right - seen, behavior: quick || reduced() ? 'auto' : 'smooth' });
  }
  if (comment) d.querySelector<HTMLElement>('.d-say [contenteditable]')?.focus();
  else d.focus({ preventScroll: true });
  if (S.marks.has(id)) setTimeout(() => S.open === id && markSeen(id), 1600);
}

function play(): void {
  if (running) return;
  running = true;
  frame();
  run({
    step(dt) {
      spring.step(dt);
      if (Math.abs(spring.x - spring.to) >= 0.002 || Math.abs(spring.v) >= 0.05) return frame();
      spring.x = spring.to;
      running = false;
      frame();
      if (!spring.to) hide();
      return false;
    },
  });
}

function frame(): void {
  const d = panel();
  const p = clamp(spring.x, 0, 1.02);
  const inner = d.querySelector<HTMLElement>('.d-in');
  const seed = d.querySelector<HTMLElement>('.d-seed');
  if (p >= 0.999 || !from) {
    d.style.transform = d.style.clipPath = '';
    d.style.opacity = p >= 0.999 ? '' : String(p);
    if (inner) inner.style.opacity = '';
    seed?.remove();
    return;
  }
  const main = document.getElementById('main')!.getBoundingClientRect();
  const f = from();
  const [w, h, q] = [d.offsetWidth, d.offsetHeight, 1 - p];
  d.style.opacity = '';
  d.style.transform = `translate3d(${(f.left - main.left - d.offsetLeft) * q}px,${(f.top - main.top - d.offsetTop) * q}px,0)`;
  d.style.clipPath = `inset(0 ${Math.max(0, w - f.width * q - w * p)}px ${Math.max(0, h - f.height * q - h * p)}px 0 round ${12 + 4 * p}px)`;
  if (inner) inner.style.opacity = String(clamp((p - 0.12) / 0.45));
  if (seed) seed.style.opacity = String(clamp(1 - p * 3.2));
}

export function closeCard(quick = lastInputWasKeyboard()): void {
  const id = S.open;
  if (!id) return;
  const hadFocus = panel().contains(document.activeElement);
  // Whatever was being written is saved when it loses the focus, with the panel still there.
  if (hadFocus) (document.activeElement as HTMLElement).blur();
  room(() => (S.open = null));
  const src = [inkEl(id), cardEl(id)].find(visible);
  if (quick || reduced()) {
    spring.x = spring.to = 0;
    spring.v = 0;
    hide();
  } else {
    from = turnBack(src ? () => src.getBoundingClientRect() : running ? from : null, (p) => p);
    spring.tune(SPRING.quick);
    spring.to = 0;
    play();
  }
  if (hadFocus) src?.focus({ preventScroll: true });
}

function hide(): void {
  if (S.open) return;
  const d = panel();
  d.querySelector('.d-seed')?.remove();
  d.style.cssText = '';
  update(() => (S.panel = null));
}

closing.now = () => closeCard(true);
opening.card = (id) => openCard(id);
