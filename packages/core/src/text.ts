import { BoardError } from './errors.ts';

/**
 * Rule 8: nothing invisible in a text. These characters draw nothing, or change the order in which
 * the rest is read, so they can carry content that a person does not see.
 */
const ALWAYS_HIDDEN =
  /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B\u200C\u200E\u200F\u2028-\u202E\u2060-\u206F\u2800\u3164\uFE00-\uFE0D\uFEFF\uFFA0\uFFF0-\uFFFC\u{1BCA0}-\u{1BCA3}\u{1D173}-\u{1D17A}\u{E0000}-\u{E0FFF}]/u;
/** Joiners and style selectors are legitimate only as part of an emoji. */
const EMOJI_PARTS = /(?:\p{Extended_Pictographic}|[0-9#*](?=\uFE0F?\u20E3)|\p{Regional_Indicator})(?:[\uFE0E\uFE0F]|\p{Emoji_Modifier}|\u20E3|\u200D(?=\p{Extended_Pictographic}))*/gu;
const EMOJI_START = /^[\p{Extended_Pictographic}\p{Regional_Indicator}0-9#*]/u;
const LOOSE_JOINER = /[\u200D\uFE0E\uFE0F]/u;
const EMOJI_OR_HIDDEN = new RegExp(`${EMOJI_PARTS.source}|${ALWAYS_HIDDEN.source}|${LOOSE_JOINER.source}`, 'gu');

export function hiddenCharacter(text: string): { index: number; code: string } | null {
  const masked = text.replace(EMOJI_PARTS, (m) => 'x'.repeat(m.length));
  const found = ALWAYS_HIDDEN.exec(text) ?? LOOSE_JOINER.exec(masked);
  if (found) return { index: found.index, code: hex(found[0]) };
  const broken = text.isWellFormed() ? -1 : [...text].findIndex((c) => !c.isWellFormed());
  return broken >= 0 ? { index: broken, code: 'U+D800' } : null;
}

const hex = (c: string) => `U+${(c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}`;

/** Same content, one way to write it: composed accents, `\n` line ends and ordinary spaces. */
export function unifyText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/g, ' ')
    .normalize('NFC');
}

/** For text that comes from outside and is only shown: writes each invisible character as its code. */
export function visibleText(text: string): string {
  return text.toWellFormed().replace(EMOJI_OR_HIDDEN, (found) => (EMOJI_START.test(found) ? found : `[${hex(found)}]`));
}

export const lineAt = (text: string, index: number): number => text.slice(0, index).split('\n').length;

/** Titles, notes and reasons: one line of plain text. */
export function plainText(field: string, value: string, max: number): string {
  const text = unifyText(value).replace(/[\n\t ]+/g, ' ').trim();
  const hidden = hiddenCharacter(text);
  if (hidden) throw new BoardError('hidden_character', { field, code: hidden.code }, { field, ...hidden });
  const length = [...text].length;
  if (length > max) throw new BoardError('too_long', { field, max, length }, { field, max, length });
  return text;
}

export function requiredText(field: string, value: string, max: number): string {
  const text = plainText(field, value, max);
  if (!text) throw new BoardError('empty', { field }, { field });
  return text;
}
