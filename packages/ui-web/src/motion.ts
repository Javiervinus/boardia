import { MS, SPRING, type SpringTuning } from '@task-board/tokens';

/**
 * Springs that keep their speed when the target changes.
 * `flip`: neighbours make room. `travel`: one card goes somewhere else, and can be caught or sent elsewhere on the way.
 */
const query = matchMedia('(prefers-reduced-motion: reduce)');
export const reduced = (): boolean => query.matches || document.documentElement.dataset.motion === 'less';

export interface Job {
  step(dt: number): false | void;
}

const active = new Set<Job>();
let raf = 0;
let last = 0;

function tick(now: number) {
  const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
  last = now;
  for (const job of [...active]) if (active.has(job) && job.step(dt) === false) active.delete(job);
  raf = active.size ? requestAnimationFrame(tick) : 0;
}

export function run<T extends Job>(job: T): T {
  active.add(job);
  if (!raf) {
    last = performance.now();
    raf = requestAnimationFrame(tick);
  }
  return job;
}

export const stop = (job: Job): void => void active.delete(job);

export class Spring {
  x: number;
  v = 0;
  to: number;
  private k = 0;
  private c = 0;

  constructor(x: number, tuning: SpringTuning = SPRING.room) {
    this.x = x;
    this.to = x;
    this.tune(tuning);
  }

  tune([response, damping]: SpringTuning): this {
    const w = (2 * Math.PI) / response;
    this.k = w * w;
    this.c = 2 * damping * w;
    return this;
  }

  step(dt: number): number {
    const n = Math.ceil(dt / 0.004);
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      this.v += (-this.k * (this.x - this.to) - this.c * this.v) * h;
      this.x += this.v * h;
    }
    return this.x;
  }

  rest(e = 0.4): boolean {
    return Math.abs(this.x - this.to) < e && Math.abs(this.v) < 12;
  }
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
  v?: [number, number];
}

interface Flip extends Job {
  x: Spring;
  y: Spring;
}

const flips = new WeakMap<Element, Flip>();

const shift = (el: Element): [number, number] => {
  const f = flips.get(el);
  return f ? [f.x.x, f.y.x] : [0, 0];
};

/** Where it will rest. */
export function rectOf(el: Element): Rect {
  const b = el.getBoundingClientRect();
  const [x, y] = shift(el);
  return { x: b.left - x, y: b.top - y, w: b.width, h: b.height };
}

/** Where it is on screen right now, even while it makes room. */
export function seen(el: Element): Rect {
  const b = el.getBoundingClientRect();
  const f = flips.get(el);
  return { x: b.left, y: b.top, w: b.width, h: b.height, v: f ? [f.x.v, f.y.v] : [0, 0] };
}

export function still(el: HTMLElement): void {
  const f = flips.get(el);
  if (!f) return;
  active.delete(f);
  flips.delete(el);
  el.style.transform = '';
}

export interface FlipOptions {
  spring?: SpringTuning;
  skip?: (el: HTMLElement) => boolean;
}

export function flip<T>(els: Iterable<HTMLElement>, mutate: () => T, { spring = SPRING.room, skip }: FlipOptions = {}): T {
  if (reduced()) return mutate();
  const before = new Map<HTMLElement, [number, number]>();
  for (const el of els)
    if (el.isConnected && el.offsetParent) {
      const b = el.getBoundingClientRect();
      before.set(el, [b.left, b.top]);
    }
  const out = mutate();
  const jobs: [HTMLElement, number, number][] = [];
  for (const [el, [left, top]] of before) {
    if (!el.isConnected || !el.offsetParent || skip?.(el)) continue;
    const b = el.getBoundingClientRect();
    const [sx, sy] = shift(el);
    const dx = left - (b.left - sx);
    const dy = top - (b.top - sy);
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5 && !flips.has(el)) continue;
    jobs.push([el, dx, dy]);
  }
  for (const [el, dx, dy] of jobs) {
    let f = flips.get(el);
    if (!f) {
      const made: Flip = {
        x: new Spring(0),
        y: new Spring(0),
        step(dt) {
          const x = made.x.step(dt);
          const y = made.y.step(dt);
          if ((made.x.rest() && made.y.rest()) || !el.isConnected) {
            el.style.transform = '';
            flips.delete(el);
            return false;
          }
          el.style.transform = `translate3d(${x}px,${y}px,0)`;
        },
      };
      f = made;
      flips.set(el, made);
      run(made);
    }
    f.x.tune(spring);
    f.y.tune(spring);
    f.x.x = dx;
    f.y.x = dy;
    f.x.to = f.y.to = 0;
    el.style.transform = `translate3d(${dx}px,${dy}px,0)`;
  }
  return out;
}

const div = (className: string) => Object.assign(document.createElement('div'), { className });

export function copy(node: HTMLElement, width: number, className: string): HTMLElement {
  const c = node.cloneNode(true) as HTMLElement;
  c.removeAttribute('id');
  c.removeAttribute('tabindex');
  c.style.cssText = '';
  c.style.width = `${width}px`;
  c.style.visibility = 'visible';
  c.removeAttribute('data-air');
  c.classList.remove('is-open');
  c.classList.add(className);
  c.setAttribute('aria-hidden', 'true');
  c.inert = true;
  return c;
}

const layer = (): HTMLElement => document.getElementById('fly')!;

/**
 * The card in the air. The same piece flies, is caught, is dragged and is let go, so nothing jumps in between.
 * Its shadow appears before it moves, stays the same on the way and leaves once it has landed.
 */
export class Air {
  readonly g = div('ghost');
  readonly s: Record<'x' | 'y' | 'w' | 'h' | 'tilt', Spring>;
  veil = 1;
  face = 1;
  private readonly shade = div('g-shade');
  private readonly box = div('g-box');
  private readonly size: { w: number; h: number };

  constructor(r: Rect, node: HTMLElement, { soft = false, slow = false } = {}) {
    this.size = { w: r.w, h: r.h };
    this.g.append(this.shade, this.box);
    this.box.append(copy(node, r.w, 'g-face'));
    layer().append(this.g);
    this.shade.style.width = `${r.w}px`;
    this.shade.style.height = `${r.h}px`;
    if (slow) this.shade.animate([{ opacity: 0 }, { opacity: 1 }], MS.short);
    if (soft) this.g.animate([{ opacity: 0 }, { opacity: 1 }], MS.short);
    this.s = { x: new Spring(r.x), y: new Spring(r.y), w: new Spring(r.w), h: new Spring(r.h), tilt: new Spring(0, SPRING.hand) };
    this.draw();
  }

  rect(): Rect {
    return { x: this.s.x.x, y: this.s.y.x, w: this.s.w.x, h: this.s.h.x };
  }

  /** The look it will have where it lands goes on top and shows little by little. */
  wear(el: HTMLElement, width: number): void {
    const next = copy(el, width, 'g-face');
    while (this.face >= 1 && this.box.children.length > 1) this.box.firstChild!.remove();
    this.face = 0;
    next.style.opacity = '0';
    this.box.append(next);
  }

  show(amount: number): void {
    if (amount <= this.face) return;
    this.face = amount;
    (this.box.lastChild as HTMLElement).style.opacity = String(amount);
  }

  tag(text: string | undefined): void {
    const old = this.g.querySelector('.who');
    if (old?.textContent === text) return;
    old?.remove();
    if (!text) return;
    const who = div('who');
    who.textContent = text;
    this.g.append(who);
  }

  draw(): void {
    const { x, y, w, h, tilt } = this.s;
    this.g.style.transform = `translate3d(${x.x}px,${y.x}px,0) rotate(${tilt.x}deg)`;
    this.g.style.opacity = String(this.veil);
    this.box.style.width = `${w.x}px`;
    this.box.style.height = `${h.x}px`;
    this.shade.style.transform = `scale(${w.x / this.size.w},${h.x / this.size.h})`;
  }

  land(): void {
    this.box.remove();
    this.g.classList.remove('catch');
    this.g.animate([{ opacity: 1 }, { opacity: 0 }], { duration: MS.short, fill: 'forwards' }).onfinish = () => this.g.remove();
  }
}

export interface Trip {
  /** A place and a look, or a card already in the air. */
  from: { rect: Rect; node: HTMLElement; v?: [number, number] } | { air: Air; v?: [number, number] };
  /** Waits, hidden, at the destination. */
  toEl?: HTMLElement | undefined;
  toRect?: (() => Rect) | undefined;
  tag?: string | undefined;
  hold?: number;
  fadeIn?: boolean;
  fadeOut?: boolean;
  grab?: boolean;
  spring?: SpringTuning;
  onLand?: () => void;
}

interface Flight extends Job {
  air: Air;
  toEl: HTMLElement | undefined;
  /** `keep`: the card stays in the air, for the hand or for another trip. */
  end(keep?: boolean): void;
}

export const flights = new Map<string, Flight>();

export function travel(id: string, { from, toEl, toRect, tag, hold = 0, fadeIn = false, fadeOut = false, grab = false, spring = SPRING.travel, onLand }: Trip): void {
  const old = flights.get(id);
  const flying = 'air' in from ? from.air : old?.air;
  old?.end(true);
  if (reduced()) {
    flying?.g.remove();
    onLand?.();
    return;
  }
  const air = flying ?? new Air((from as { rect: Rect }).rect, (from as { node: HTMLElement }).node, { soft: fadeIn, slow: hold > 0 });
  const s = air.s;
  if (from.v || !old) [s.x.v, s.y.v] = from.v ?? ('rect' in from ? from.rect.v : undefined) ?? [0, 0];
  if (toEl) {
    still(toEl);
    toEl.dataset.air = '';
  }
  const target = toRect ?? (() => rectOf(toEl!));
  const first = target();
  if (toEl) air.wear(toEl, first.w);
  air.tag(tag);
  air.g.dataset.id = id;
  air.g.classList.toggle('catch', grab && !!toEl);
  s.x.tune(spring);
  s.y.tune(spring);
  s.w.tune(SPRING.room);
  s.h.tune(SPRING.room);
  s.tilt.to = 0;
  const total = Math.max(1, Math.hypot(first.x - s.x.x, first.y - s.y.x));
  let pause = flying ? 0 : hold;
  let over = false;
  const job: Flight = {
    air,
    toEl,
    end(keep) {
      if (over) return;
      over = true;
      active.delete(job);
      flights.delete(id);
      toEl?.removeAttribute('data-air');
      if (!keep) air.g.remove();
      onLand?.();
    },
    step(dt) {
      if (pause > 0) {
        pause -= dt;
        return;
      }
      if (!toRect && !toEl!.isConnected) {
        job.end();
        return false;
      }
      const t = target();
      s.x.to = t.x;
      s.y.to = t.y;
      s.w.to = t.w;
      s.h.to = t.h;
      for (const spring of Object.values(s)) spring.step(dt);
      const p = Math.max(0, Math.min(1, 1 - Math.hypot(t.x - s.x.x, t.y - s.y.x) / total));
      if (toEl) air.show(Math.min(1, Math.max(0, (p - 0.35) / 0.4)));
      air.veil = fadeOut ? Math.min(air.veil, (1 - p) * 4) : Math.min(1, air.veil + (dt * 1000) / MS.short);
      air.draw();
      if (s.x.rest(0.6) && s.y.rest(0.6) && s.h.rest(0.8) && s.tilt.rest(0.15)) {
        job.end(true);
        if (fadeOut) air.g.remove();
        else air.land();
        return false;
      }
    },
  };
  flights.set(id, job);
  run(job);
}

/** A hand takes the card out of the air, exactly where it is. */
export function take(id: string): Air | null {
  const flight = flights.get(id);
  if (!flight) return null;
  flight.end(true);
  return flight.air;
}

/** Everything that was moving is already at its place. */
export function settle(): void {
  for (const flight of [...flights.values()]) flight.end();
}
