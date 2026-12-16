// Round 7: the shortcut that opens the box from any app. It is kept on this computer, not on the board: the app
// registers it with the system when it starts. Here are its words, and the rules that refuse one already in use
// (round7/box.js, `R7.why`).

export type Os = 'mac' | 'win' | 'linux';
export interface Keys {
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
  code: string;
}
const MODS = ['ctrl', 'alt', 'shift', 'meta'] as const;

/** ⌃⌥N on the Mac, Ctrl+Alt+N elsewhere. */
export const HOTKEY = 'ctrl+alt+KeyN';

/** How the app and the system write it: `ctrl+alt+KeyN`. */
export const sig = (k: Keys): string => [...MODS.filter((m) => k[m]), k.code].join('+');
export function parse(text: string): Keys | null {
  const parts = text.split('+');
  const code = parts.pop() ?? '';
  if (!code || parts.some((p) => !(MODS as readonly string[]).includes(p))) return null;
  return { ctrl: parts.includes('ctrl'), alt: parts.includes('alt'), shift: parts.includes('shift'), meta: parts.includes('meta'), code };
}

const MAC: [keyof Omit<Keys, 'code'>, string, string][] = [
  ['ctrl', '⌃', 'Control'],
  ['alt', '⌥', 'Opción'],
  ['shift', '⇧', 'Mayúsculas'],
  ['meta', '⌘', 'Comando'],
];
const WIN: [keyof Omit<Keys, 'code'>, string, string][] = [
  ['meta', 'Win', 'Win'],
  ['ctrl', 'Ctrl', 'Ctrl'],
  ['alt', 'Alt', 'Alt'],
  ['shift', 'Shift', 'Shift'],
];
export const keyName = (code: string): string => (code === 'Space' ? 'Espacio' : /^Key/.test(code) ? code.slice(3) : /^Digit/.test(code) ? code.slice(5) : code);
/** Each key on its own, as drawn (`⌃` `⌥` `N`), or as read aloud (`Control` `Opción` `N`). */
export function parts(k: Partial<Keys>, os: Os, aloud = false): string[] {
  const mods = (os === 'mac' ? MAC : WIN).filter(([m]) => k[m]).map((m) => m[aloud ? 2 : 1]);
  return k.code ? [...mods, keyName(k.code)] : mods;
}
export const combo = (k: Keys, os: Os): string => parts(k, os).join(os === 'mac' ? '' : '+');
export const aloud = (k: Keys, os: Os): string => parts(k, os, true).join(' ');

const SYS = {
  mac: ['ctrl+meta+KeyQ', 'ctrl+meta+KeyF', 'shift+meta+Digit3', 'shift+meta+Digit4', 'shift+meta+Digit5', 'alt+meta+Escape', 'alt+meta+KeyD'],
  win: ['alt+Tab', 'alt+F4'],
};
/** Ctrl+Alt with these writes a sign on a Spanish keyboard. */
const AT = ['KeyQ', 'KeyE', 'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0'];

/** Why it is refused, before the system is asked. Empty: it can be tried. */
export function why(k: Keys, os: Os): string {
  const c = combo(k, os);
  const code = k.code;
  if (!/^(Key[A-Z]|Digit\d|Space|F\d{1,2})$/.test(code)) return 'Elige una letra, un número o Espacio.';
  if (os === 'mac') {
    if (!k.ctrl && !k.alt && !k.meta) return 'Usa al menos ⌃, ⌥ o ⌘.';
    if ((code === 'Space' && (k.meta || k.ctrl)) || SYS.mac.includes(sig(k))) return `El sistema ya usa ${c}. Prueba otra.`;
    if ((k.meta || k.ctrl) && !k.alt && !(k.meta && k.ctrl)) return `Muchas apps ya usan ${c}. Prueba otra.`;
    if (k.alt && !k.ctrl && !k.meta && /^(Key|Digit)/.test(code)) return `${c} escribe un signo. Prueba otra.`;
    return '';
  }
  if (k.meta || SYS.win.includes(sig(k)) || (k.alt && !k.ctrl && code === 'Space')) return `Windows ya usa ${c}. Prueba otra.`;
  if (!k.ctrl && !k.alt) return 'Usa al menos Ctrl o Alt.';
  if (k.ctrl && !k.alt) return `Muchas apps ya usan ${c}. Prueba otra.`;
  if (k.alt && !k.ctrl) return `${c} abre menús en muchas apps. Prueba otra.`;
  if (AT.includes(code) && !k.shift) return `En un teclado en español, ${c} escribe un signo. Prueba otra.`;
  return '';
}

/** The keys held down, from a key event. */
export const held = (e: { ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean }): Omit<Keys, 'code'> => ({ ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, meta: e.metaKey });
export const MOD_KEYS = ['Control', 'Alt', 'Shift', 'Meta', 'AltGraph', 'OS'];
