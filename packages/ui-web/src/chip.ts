import { EASE, MS } from '@task-board/tokens';
import { reduced } from './motion.ts';

// What the hand carries over the list: a small piece with a logo and a name. It follows the pointer and flies to where it stays.

let chip: HTMLElement | null = null;
const at = (x: number, y: number) => `translate3d(${x}px,${y}px,0)`;

/** `face` is copied from the screen. */
export function showChip(text: string, face: Element | null, x: number, y: number): void {
  chip?.remove();
  chip = Object.assign(document.createElement('div'), { className: 'chip-air', ariaHidden: 'true' });
  const body = document.createElement('div');
  if (face) body.append(face.cloneNode(true));
  body.append(Object.assign(document.createElement('span'), { textContent: text }));
  chip.append(body);
  document.getElementById('fly')!.append(chip);
  moveChip(x, y);
  if (!reduced()) body.animate([{ opacity: 0, transform: 'scale(.94)' }, { opacity: 1, transform: 'none' }], { duration: MS.short, easing: EASE.out });
}

export const moveChip = (x: number, y: number): void => void (chip && (chip.style.transform = at(x + 16, y + 20)));

/** Without a place to go it just leaves. */
export function landChip(to: Element | null | undefined, time: number = MS.mid): void {
  const piece = chip;
  chip = null;
  if (!piece) return;
  const r = to?.getBoundingClientRect();
  if (reduced() || !r?.width) return piece.remove();
  const end = at(r.left, r.top + r.height / 2 - 16);
  piece.animate([{ transform: piece.style.transform, opacity: 1 }, { transform: end, opacity: 1, offset: 0.8 }, { transform: end, opacity: 0 }], { duration: time, easing: EASE.move, fill: 'forwards' }).onfinish = () => piece.remove();
}
