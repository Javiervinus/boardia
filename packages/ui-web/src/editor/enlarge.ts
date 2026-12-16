import { EASE, MS, SPRING } from '@task-board/tokens';
import { downloadUrl, sizeText } from '../files.ts';
import { iconHtml, type IconName } from '../icons.tsx';
import { reduced, run, Spring } from '../motion.ts';
import { platform } from '../platform/index.ts';
import { s } from '../strings/index.ts';
import { toast } from '../sync.ts';

export interface Enlarged {
  id: string;
  kind: 'image' | 'video' | 'html' | 'file';
  url: string;
  name: string;
  caption: string;
  size: number;
  w: number | null;
  h: number | null;
  /** How it is saved when it does not live in the board, like a file of Jira. */
  save?: () => void;
}

const clamp = (n: number, low = 0, high = 1) => Math.min(high, Math.max(low, n));
let current: { close(): void; step(by: -1 | 1): void; box: HTMLElement; focused: HTMLElement | null; replace(): void } | null = null;
let opening = false;

/** What each figure on the screen shows, to go from one to the next. */
export const figures = new WeakMap<Element, Enlarged>();

export const isEnlarged = (): boolean => current !== null || opening;
export const closeEnlarged = (): void => current?.close();

export const saveAttachment = (id: string, name: string): void =>
  void downloadUrl(id).then((url) => {
    platform.saveFile(url, name);
    toast(s.media.saved(name));
  });

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', ...kids: (Node | string)[]) => {
  const el = Object.assign(document.createElement(tag), { className });
  el.append(...kids);
  return el;
};
const button = (icon: IconName, label: string, title = label, className = '') => {
  const b = Object.assign(make('button', className), { type: 'button', title, innerHTML: iconHtml(icon) });
  b.setAttribute('aria-label', label);
  return b;
};

/** What is in the text grows from its place to the middle of the window, and goes back to the same place. */
export async function enlarge(figure: HTMLElement, jump: -1 | 0 | 1 = 0): Promise<void> {
  const what = figures.get(figure);
  if (!what || opening || (current && !jump)) return;
  const last = current;
  const { id, kind, url, name, caption, size, w, h } = what;
  const host = document.getElementById('window') ?? document.body;
  const from = figure.querySelector<HTMLElement>('.m-view')!;
  const inner = from.querySelector<HTMLImageElement | HTMLVideoElement>('img, video');
  const nw = w || (inner instanceof HTMLImageElement ? inner.naturalWidth : inner?.videoWidth) || 880;
  const nh = h || (inner instanceof HTMLImageElement ? inner.naturalHeight : inner?.videoHeight) || 600;
  const W = host.offsetWidth;
  const H = host.offsetHeight;
  const top = 72;
  const low = caption ? 56 : 32;
  const side = W < 700 ? 12 : 64;
  const zoom = Math.min((W - side * 2) / nw, (H - top - low) / nh, kind === 'image' ? 1.5 : kind === 'html' ? 1.2 : 9);
  const T = { w: Math.round(nw * zoom), h: Math.round(nh * zoom), x: 0, y: 0 };
  T.x = Math.round((W - T.w) / 2);
  T.y = Math.round(top + (H - top - low - T.h) / 2);

  const box = make('div', `big k-${kind}`);
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-label', name);
  const back = make('div', 'big-bg');
  const shut = button('x', s.media.close, `${s.media.close} (Esc)`);
  const author = figure.closest('.say')?.querySelector('b')?.textContent;
  const tools = make('div', 'r3-tools');
  const head = make('header', '', make('b', '', name), ...(author ? [make('span', '', author)] : []), tools, shut);
  const headWidth = Math.min(W - 24, Math.max(T.w, 480));
  head.style.cssText = `left:${Math.max(12, (W - headWidth) / 2)}px;width:${headWidth}px;top:${T.y - 48}px`;
  const view = make('div', 'big-view');
  view.style.cssText = `width:${T.w}px;height:${T.h}px`;
  box.append(back, head, view);
  if (caption) box.append(make('p', 'r3-under', caption));

  let ready: Promise<unknown>;
  if (kind === 'html') {
    const frame = make('iframe');
    frame.setAttribute('sandbox', '');
    frame.title = name;
    frame.style.cssText = `width:${nw}px;height:${nh}px;transform:scale(${(T.w + 1) / nw})`;
    ready = new Promise((ok) => frame.addEventListener('load', ok, { once: true }));
    frame.src = url;
    view.append(frame);
  } else if (kind === 'video') {
    const video = Object.assign(make('video'), { src: url, loop: true, playsInline: true, controls: true });
    ready = new Promise((ok) => video.addEventListener('loadeddata', ok, { once: true })).then(() => video.play().catch(() => {}));
    view.append(video);
  } else {
    const image = Object.assign(make('img'), { src: url, alt: name, draggable: false });
    ready = image.decode().catch(() => {});
    view.append(image);
    const real = button('search', s.media.real, s.media.realTitle);
    real.setAttribute('aria-pressed', 'false');
    real.onclick = () => {
      const on = real.getAttribute('aria-pressed') !== 'true';
      real.setAttribute('aria-pressed', String(on));
      if (on) box.append(realSize(url, name));
      else box.querySelector('.r3-zoom')?.remove();
    };
    tools.append(real);
  }
  const save = button('save', s.media.save);
  save.onclick = () => (what.save ? what.save() : saveAttachment(id, name));
  tools.prepend(make('span', 'num', sizeText(size)));
  tools.append(save);

  // The pictures and videos of the same text are one step away.
  const area = figure.closest('.d-scroll, .view, #project, .rich') ?? document.body;
  const all = [...area.querySelectorAll<HTMLElement>('.m')].filter((f) => f.offsetWidth && ['image', 'video'].includes(figures.get(f)?.kind ?? ''));
  const at = all.indexOf(figure);
  const step = (by: -1 | 1) => void (at >= 0 && all[at + by]?.isConnected && enlarge(all[at + by]!, by));
  if (all.length > 1 && at >= 0)
    for (const [by, icon, label] of [[-1, 'back', s.media.back], [1, 'next', s.media.next]] as const) {
      const b = button(icon, label, label, `r3-side ${icon}`);
      b.disabled = !all[at + by];
      b.onclick = () => step(by);
      box.append(b);
    }

  const focused = last?.focused ?? (document.activeElement as HTMLElement | null);
  const p = new Spring(0);
  let moving = false;
  const draw = () => {
    const hostBox = host.getBoundingClientRect();
    const b = from.getBoundingClientRect();
    const q = 1 - p.x;
    const f = { x: b.left - hostBox.left, y: b.top - hostBox.top, w: b.width, h: b.height };
    // A small one shows its middle, so it grows from there.
    const start = Math.max(f.w / T.w, Math.min(f.h / T.h, 1));
    const crop = Math.max(0, T.w - f.w / start) / 2;
    const n = Math.max(0.01, start * q + p.x);
    view.style.transform = `translate3d(${(f.x - crop * start) * q + T.x * p.x}px,${f.y * q + T.y * p.x}px,0) scale(${n})`;
    view.style.clipPath = `inset(0 ${crop * q}px ${Math.max(0, T.h - ((f.h / start) * q + T.h * p.x))}px ${crop * q}px round ${(10 * q + 14 * p.x) / n}px)`;
    back.style.opacity = String(clamp(p.x));
    for (const el of box.children) if (el !== back && el !== view) (el as HTMLElement).style.opacity = String(clamp((p.x - 0.75) * 4));
  };
  const leave = () => {
    box.remove();
    from.style.visibility = '';
  };
  const end = () => {
    leave();
    current = null;
    if (focused?.isConnected) focused.focus({ preventScroll: true });
  };
  const go = (to: 0 | 1) => {
    if (!to) box.querySelector('.r3-zoom')?.remove();
    p.tune(to ? SPRING.room : SPRING.quick);
    p.to = to;
    if (reduced()) {
      p.x = 1;
      draw();
      box.animate([{ opacity: 1 - to }, { opacity: to }], MS.short).onfinish = () => to || end();
      return;
    }
    if (moving) return;
    moving = true;
    run({
      step(dt) {
        p.step(dt);
        if (Math.abs(p.x - p.to) < 0.0015 && Math.abs(p.v) < 0.03) {
          p.x = p.to;
          draw();
          moving = false;
          if (!p.to) end();
          return false;
        }
        draw();
      },
    });
  };
  opening = true;
  box.style.visibility = 'hidden';
  host.append(box);
  from.scrollIntoView({ block: 'nearest' });
  await Promise.race([ready, new Promise((ok) => setTimeout(ok, 260))]);
  opening = false;
  // It was closed while the next one was loading.
  if (jump && current !== last) return box.remove();
  current = { close: () => go(0), step, box, focused, replace: leave };
  box.onclick = (event) => {
    const target = event.target as HTMLElement;
    if (shut.contains(target) || target.matches('.big-bg, .big-view > img')) go(0);
  };
  box.onkeydown = (event) => {
    const by = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
    if (by && !(event.target as HTMLElement).matches('video')) {
      event.preventDefault();
      event.stopPropagation();
      return step(by);
    }
    if (event.key !== 'Tab') return;
    event.preventDefault();
    const stops = [...box.querySelectorAll<HTMLElement>('button:not(:disabled), video')];
    const next = stops.indexOf(document.activeElement as HTMLElement) + (event.shiftKey ? -1 : 1);
    stops.at(next % stops.length)!.focus();
  };
  const bySide = document.activeElement?.matches('.r3-side') ? (jump < 0 ? 'back' : 'next') : 'none';
  if (jump) {
    last!.replace();
    p.x = p.to = 1;
  }
  draw();
  from.style.visibility = 'hidden';
  box.style.visibility = '';
  if (!jump) go(1);
  else if (!reduced()) view.firstElementChild!.animate([{ opacity: 0, transform: `translateX(${jump * 36}px)` }, { opacity: 1, transform: 'none' }], { duration: MS.mid, easing: EASE.out });
  (box.querySelector<HTMLElement>(`.r3-side.${bySide}:enabled`) ?? shut).focus({ preventScroll: true });
}

/** At its real size it is moved with the hand. */
function realSize(url: string, name: string): HTMLElement {
  const image = Object.assign(make('img'), { src: url, alt: name, draggable: false });
  const zone = make('div', 'r3-zoom', image);
  const centre = () => zone.scrollTo((zone.scrollWidth - zone.clientWidth) / 2, (zone.scrollHeight - zone.clientHeight) / 2);
  image.onload = centre;
  requestAnimationFrame(centre);
  if (!reduced()) image.animate([{ opacity: 0, transform: 'scale(.9)' }, { opacity: 1, transform: 'none' }], { duration: MS.mid, easing: EASE.out });
  zone.onpointerdown = (down) => {
    zone.setPointerCapture(down.pointerId);
    zone.onpointermove = (move) => zone.scrollBy(-move.movementX, -move.movementY);
  };
  zone.onpointerup = zone.onpointercancel = () => (zone.onpointermove = null);
  return zone;
}
