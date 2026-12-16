import { dark as darkColors, light } from '@task-board/tokens';
import { platform } from './platform/index.ts';

export type Choice = 'system' | 'light' | 'dark';
export const THEMES: Choice[] = ['system', 'light', 'dark'];
const KEY = 'task-board.theme';
const dark = matchMedia('(prefers-color-scheme: dark)');
export const choice = (): Choice => {
  const saved = localStorage.getItem(KEY);
  return saved === 'light' || saved === 'dark' ? saved : 'system';
};

export const now = (): 'light' | 'dark' => {
  const c = choice();
  return c === 'system' ? (dark.matches ? 'dark' : 'light') : c;
};
/** The page always says which one it is, so styles, frames and the window agree. */
export function paint(): void {
  document.documentElement.dataset.theme = now();
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', (now() === 'dark' ? darkColors : light).win);
}

/** The window and what the system draws for it (its menus) take the look too. */
export const tell = (): void => platform.ready(now(), choice());

export function choose(next: Choice): void {
  if (next === 'system') localStorage.removeItem(KEY);
  else localStorage.setItem(KEY, next);
  paint();
  tell();
}
dark.addEventListener('change', () => {
  paint();
  tell();
});
