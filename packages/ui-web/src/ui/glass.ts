import { platform, type Area } from '../platform/index.ts';

// The material of the system behind the box over the other apps. It takes the box's final place, not its scale, and
// follows its height at once; its opacity goes with the box's as it appears and goes.

let watch: ResizeObserver | null = null;

const areaOf = (box: HTMLElement): Area => {
  const r = box.getBoundingClientRect();
  return { x: r.left, y: r.top, w: r.width, h: r.height };
};

/** The box is out: the material appears behind it in `fade` milliseconds (on Windows, the window shows). */
export function glassOn(box: HTMLElement, fade: number): void {
  const float = platform.float;
  if (!float) return;
  watch?.disconnect();
  float.glass(areaOf(box), fade);
  watch = new ResizeObserver(() => float.glass(areaOf(box)));
  watch.observe(box);
}

/** The box goes: the material too, in `fade` milliseconds. */
export function glassOff(fade: number): void {
  watch?.disconnect();
  watch = null;
  platform.float?.glass(null, fade);
}
