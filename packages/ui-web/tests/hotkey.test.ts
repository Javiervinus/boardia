import { expect, it } from 'vitest';
import { aloud, combo, HOTKEY, parse, sig, why } from '../src/hotkey.ts';

// Round 7: the shortcut to write from any app, its words and the ones it refuses (round7/box.js, R7.why).
const k = (text: string) => parse(text)!;

it('reads and writes the shortcut as the app keeps it', () => {
  expect(parse(HOTKEY)).toEqual({ ctrl: true, alt: true, shift: false, meta: false, code: 'KeyN' });
  expect(sig(k('shift+meta+Digit3'))).toBe('shift+meta+Digit3');
  expect(parse('hyper+KeyN')).toBeNull();
  expect(parse('')).toBeNull();
});

it('draws it as each system does', () => {
  expect(combo(k(HOTKEY), 'mac')).toBe('⌃⌥N');
  expect(combo(k(HOTKEY), 'win')).toBe('Ctrl+Alt+N');
  expect(combo(k('ctrl+alt+Space'), 'win')).toBe('Ctrl+Alt+Espacio');
  expect(aloud(k(HOTKEY), 'mac')).toBe('Control Opción N');
});

it('takes the one it starts with on both systems', () => {
  expect(why(k(HOTKEY), 'mac')).toBe('');
  expect(why(k(HOTKEY), 'win')).toBe('');
});

it('refuses on the Mac what the system or most apps use', () => {
  expect(why(k('meta+ArrowUp'), 'mac')).toBe('Elige una letra, un número o Espacio.');
  expect(why(k('shift+KeyN'), 'mac')).toBe('Usa al menos ⌃, ⌥ o ⌘.');
  expect(why(k('meta+Space'), 'mac')).toBe('El sistema ya usa ⌘Espacio. Prueba otra.');
  expect(why(k('shift+meta+Digit4'), 'mac')).toBe('El sistema ya usa ⇧⌘4. Prueba otra.');
  expect(why(k('meta+KeyN'), 'mac')).toBe('Muchas apps ya usan ⌘N. Prueba otra.');
  expect(why(k('alt+KeyN'), 'mac')).toBe('⌥N escribe un signo. Prueba otra.');
  expect(why(k('alt+meta+KeyN'), 'mac')).toBe('');
});

it('refuses on Windows what the system, the menus or a Spanish keyboard use', () => {
  expect(why(k('meta+KeyN'), 'win')).toBe('Windows ya usa Win+N. Prueba otra.');
  expect(why(k('alt+Space'), 'win')).toBe('Windows ya usa Alt+Espacio. Prueba otra.');
  expect(why(k('shift+KeyN'), 'win')).toBe('Usa al menos Ctrl o Alt.');
  expect(why(k('ctrl+KeyN'), 'win')).toBe('Muchas apps ya usan Ctrl+N. Prueba otra.');
  expect(why(k('alt+KeyN'), 'win')).toBe('Alt+N abre menús en muchas apps. Prueba otra.');
  expect(why(k('ctrl+alt+KeyQ'), 'win')).toBe('En un teclado en español, Ctrl+Alt+Q escribe un signo. Prueba otra.');
  expect(why(k('ctrl+alt+shift+KeyQ'), 'win')).toBe('');
});
