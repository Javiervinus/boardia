import { s } from './strings/index.ts';

const DAY = 86_400_000;

/** Dates without a time are days of the calendar, not instants. */
export const dateOf = (text: string): Date => new Date(text.length === 10 ? `${text}T12:00` : text);

const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** Calendar days since then: 0 today, 1 yesterday, negative in the future. */
export const days = (text: string, now = new Date()): number => Math.round((midnight(now) - midnight(dateOf(text))) / DAY);

/** How quiet something is, from 0 (now) to 3 (asleep). It drives the weight and the colour of the text. */
export const level = (n: number): 0 | 1 | 2 | 3 => (n <= 2 ? 0 : n <= 7 ? 1 : n <= 20 ? 2 : 3);

export const ago = (text: string): string => s.date.ago(days(text));
export const short = (text: string): string => s.date.short(days(text));
export const onDay = (text: string): string => s.date.on(days(text), dateOf(text));
export const since = (text: string): string => s.date.since(days(text));
export const atTime = (text: string): string => s.date.at(days(text), dateOf(text));
export const dueText = (text: string): string => s.date.due(-days(text) || 0, dateOf(text));

/** A Jira key does not break at its hyphen: ACME-123 stays on one line. */
export const keepKeys = (text: string): string => text.replace(/\b([A-Z][A-Z0-9_]+-)(\d+)\b/g, '$1\u2060$2');

export const norm = (text: string): string => text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');

/** Small words that do not give a letter, after the first word: «Cocina de barrio» is CB, «El Faro» stays EF. */
const SMALL = new Set(['de', 'del', 'la', 'las', 'el', 'los', 'y', 'en']);

export const initials = (name: string): string => {
  const words = name
    .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
    .split(/[\s-]+/)
    .filter((word, i) => word && !(i && SMALL.has(word.toLowerCase())));
  return (words.length > 1 ? words[0]![0]! + words[1]![0]! : name.slice(0, 2)).toUpperCase();
};
