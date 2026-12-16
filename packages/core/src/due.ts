/**
 * Dates in words, for what is written in one line: «Pagar la tarjeta antes del 15», «Renovar el pasaporte el viernes».
 * A due date is a plain day of the board's time zone (the one of the computer that runs the server). The hour is
 * never kept: it only says that the task looks like an appointment, which goes better in a calendar.
 */

/** «Antes del 15» falls due on the 15. With 1, it would fall due on the 14: this is the only place that says it. */
export const BEFORE_DAYS = 0;

/** The reminders: the eve, at this hour, and the morning of the day, at this one. Hours of the board's time zone. */
export const EVE_HOUR = 19;
export const MORNING_HOUR = 8;

export const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'] as const;
export const WEEKDAYS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'] as const;

export interface DueWords {
  /** The day, `YYYY-MM-DD`, or null when the text says none. */
  due_date: string | null;
  /** The text without the date. With no date, the same text. An hour stays in it. */
  title: string;
  /** The words that were the date, as written. */
  phrase: string | null;
  /** It names an hour: «a las 10», «18:30», «9am». */
  has_time: boolean;
}

/** The day of a moment in a time zone; without one, in the zone of this computer. */
/** What a change with a date in words answers: the words it read, and whether they named an hour. */
export interface DueHint {
  phrase: string | null;
  has_time: boolean;
}

export function dayOf(at: Date = new Date(), timeZone?: string): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(at);
  const part = (type: string) => parts.find((x) => x.type === type)!.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

// Days are counted as UTC dates, so a change of hour in some zone never moves them.
const asDate = (day: string) => new Date(`${day}T00:00:00Z`);
const asDay = (date: Date) => date.toISOString().slice(0, 10);
export const addDays = (day: string, n: number): string => {
  const date = asDate(day);
  date.setUTCDate(date.getUTCDate() + n);
  return asDay(date);
};
export const weekdayOf = (day: string): number => asDate(day).getUTCDay();
/** Days from one day to another: 1 from today to tomorrow, -1 to yesterday. */
export const daysBetween = (from: string, to: string): number => Math.round((asDate(to).getTime() - asDate(from).getTime()) / 86_400_000);
const dayFrom = (year: number, month: number, date: number): string | null => {
  const found = new Date(Date.UTC(year, month, date));
  return found.getUTCMonth() === ((month % 12) + 12) % 12 && found.getUTCDate() === date ? asDay(found) : null;
};
/** The last day of the month of a day. */
export const monthEnd = (day: string): string => {
  const date = asDate(day);
  return asDay(new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)));
};
/** The Sunday that closes the week of a day: «esta semana» runs from today to it. */
export const weekEnd = (day: string): string => addDays(day, (7 - weekdayOf(day)) % 7);

const plain = (word: string) => word.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const monthIndex = (word: string) => {
  const found = plain(word);
  return found === 'setiembre' ? 8 : MONTHS.findIndex((month) => plain(month) === found);
};

/** The next one; when it is today, the one of the next week. */
const next = (today: string, weekday: number) => addDays(today, (weekday - weekdayOf(today) + 7) % 7 || 7);

/** «El 15»: this month, or the next one that has it when it already passed. «El 15 de enero»: this year, or the next one. */
function numbered(today: string, date: number, monthWord?: string, yearText?: string): string | null {
  if (date < 1 || date > 31) return null;
  const now = asDate(today);
  const [year, month] = [now.getUTCFullYear(), now.getUTCMonth()];
  if (monthWord) {
    const named = monthIndex(monthWord);
    if (yearText) return dayFrom(Number(yearText), named, date);
    const found = dayFrom(year, named, date);
    return found && found < today ? dayFrom(year + 1, named, date) : found;
  }
  for (let ahead = date < now.getUTCDate() ? 1 : 0; ahead < 13; ahead++) {
    const found = dayFrom(year, month + ahead, date);
    if (found) return found;
  }
  return null;
}

const MONTH = '(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)';
const WEEKDAY = '(domingo|lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado)';
const BY = '(antes\\s+del|hasta\\s+el|para\\s+el|el)';
/** Not part of a word, an hour or a bigger number. */
const ALONE = '(?![\\p{L}\\d]|[:.]\\d|\\s*(?:hs?|am|pm|a\\.\\s?m\\.|p\\.\\s?m\\.)(?![\\p{L}]))';
const END = '(?![\\p{L}\\d])';
const before = (by: string | undefined) => (by && /^antes/i.test(by) ? BEFORE_DAYS : 0);

type Rule = [RegExp, (match: RegExpExecArray, today: string) => string | null];
/** In this order: the first that gives a day wins. */
const RULES: Rule[] = [
  [
    new RegExp(`(?<![\\p{L}\\d])(?:${BY}\\s+(\\d{1,2})[º°]?(?:\\s+de\\s+${MONTH}(?:\\s+(?:de|del)\\s+(\\d{4}))?)?|(\\d{1,2})[º°]?\\s+de\\s+${MONTH}(?:\\s+(?:de|del)\\s+(\\d{4}))?)${ALONE}`, 'iu'),
    (m, today) => {
      const [by, date, month, year] = m[2] ? [m[1], m[2], m[3], m[4]] : [undefined, m[5]!, m[6], m[7]];
      const found = numbered(today, Number(date), month, year);
      return found && addDays(found, -before(by));
    },
  ],
  [
    new RegExp(`(?<![\\p{L}\\d])(?:(?:${BY}|este|esta)\\s+)?(?:pr[oó]ximo\\s+)?${WEEKDAY}(?:\\s+que\\s+viene|\\s+pr[oó]ximo)?${END}`, 'iu'),
    (m, today) => addDays(next(today, WEEKDAYS.findIndex((day) => plain(day) === plain(m[2]!))), -before(m[1])),
  ],
  [new RegExp(`(?<![\\p{L}\\d])(?:para\\s+)?pasado\\s+ma[nñ]ana${END}`, 'iu'), (_, today) => addDays(today, 2)],
  // «Por la mañana» is a time of the day, not tomorrow.
  [new RegExp(`(?<![\\p{L}\\d])(?<!(?:la|por|de|en)\\s)(?:para\\s+)?ma[nñ]ana${END}`, 'iu'), (_, today) => addDays(today, 1)],
  [new RegExp(`(?<![\\p{L}\\d])(?:para\\s+)?hoy${END}`, 'iu'), (_, today) => today],
  [new RegExp(`(?<![\\p{L}\\d])(?:para\\s+)?(?:la\\s+)?(?:semana\\s+que\\s+viene|pr[oó]xima\\s+semana)${END}`, 'iu'), (_, today) => next(today, 1)],
  [new RegExp(`(?<![\\p{L}\\d])(?:(?:a|para|hasta)\\s+)?(?:el\\s+)?fin\\s+de\\s+mes${END}`, 'iu'), (_, today) => monthEnd(today)],
];

const HOUR = new RegExp(`(?<![\\p{L}\\d])(?:a\\s+las?\\s+\\d{1,2}(?:[:.h]\\d{2})?|\\d{1,2}:\\d{2}|\\d{1,2}\\s*(?:hs?|am|pm|a\\.\\s?m\\.|p\\.\\s?m\\.)(?![\\p{L}])|mediod[ií]a|medianoche)`, 'iu');

/** What is left of the title once the date leaves it: no double spaces, no «para» or «antes» hanging at the end. */
const tidy = (text: string) =>
  text
    .replace(/\s{2,}/g, ' ')
    .replace(/(?:\s+(?:para|antes|hasta|el|del|de|a))+\s*([,;:.]?)\s*$/iu, '$1')
    .replace(/^[\s,;:-]+|[\s,;:-]+$/gu, '')
    .trim();

/**
 * The date that a line says, read on `today` (`YYYY-MM-DD`). `skip` is a phrase he already took out (the × of the
 * chip): it is not read again.
 */
export function parseDue(text: string, today: string, skip?: string): DueWords {
  const has_time = HOUR.test(text);
  for (const [pattern, resolve] of RULES) {
    const m = pattern.exec(text);
    if (!m) continue;
    const due_date = resolve(m, today);
    const phrase = m[0].trim();
    if (!due_date || (skip && plain(phrase) === plain(skip))) continue;
    const title = tidy(`${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}`);
    return { due_date, title: title || text.trim(), phrase, has_time };
  }
  return { due_date: null, title: text.trim(), phrase: null, has_time };
}

/** Where a task goes in a list by date. Canceled tasks are in none. */
export type DueGroup = 'late' | 'today' | 'week' | 'later' | 'none' | 'done';
export const DUE_GROUPS: readonly DueGroup[] = ['late', 'today', 'week', 'later', 'none', 'done'];

export function dueGroup(task: { category: string; due_date: string | null }, today: string): DueGroup | null {
  if (task.category === 'canceled') return null;
  if (task.category === 'done') return 'done';
  if (!task.due_date) return 'none';
  if (task.due_date < today) return 'late';
  if (task.due_date === today) return 'today';
  return task.due_date <= weekEnd(today) ? 'week' : 'later';
}

/** «15 de diciembre», with the year when it is not the one of today. */
export function longDay(day: string, today: string): string {
  const date = asDate(day);
  const year = date.getUTCFullYear() === asDate(today).getUTCFullYear() ? '' : ` de ${date.getUTCFullYear()}`;
  return `${date.getUTCDate()} de ${MONTHS[date.getUTCMonth()]}${year}`;
}

/** «Venció ayer», «Venció el sábado» within a week, «Venció el 27 de noviembre» before. */
export function lateText(day: string, today: string): string {
  const n = daysBetween(day, today);
  return n === 1 ? 'Venció ayer' : n < 7 ? `Venció el ${WEEKDAYS[weekdayOf(day)]}` : `Venció el ${longDay(day, today)}`;
}

/** «hoy», «mañana», «el viernes» within a week, «el 15 de enero» after. */
export function whenText(day: string, today: string): string {
  const n = daysBetween(today, day);
  return n === 0 ? 'hoy' : n === 1 ? 'mañana' : n > 1 && n < 7 ? `el ${WEEKDAYS[weekdayOf(day)]}` : `el ${longDay(day, today)}`;
}

export type ReminderKind = 'eve' | 'morning';
export interface Reminder<T> {
  task: T;
  kind: ReminderKind;
  /** When it is due to show, as an ISO moment. */
  at: string;
}

/** The moment of an hour of a day in the zone of this computer. */
const momentOf = (day: string, hour: number) => {
  const [year, month, date] = day.split('-').map(Number) as [number, number, number];
  return new Date(year, month - 1, date, hour);
};

/**
 * The reminders that fall in `(since, until]`: the eve of the day at {@link EVE_HOUR} and its morning at
 * {@link MORNING_HOUR}. Only open tasks with a date. Nothing while the list is hidden on that computer: a reminder in
 * the middle of a shared screen would show what hiding meant to keep out.
 */
export function remindersBetween<T extends { category: string; due_date: string | null; archived_at?: string | null }>(
  tasks: readonly T[],
  { since, until, hidden = false }: { since: Date; until: Date; hidden?: boolean },
): Reminder<T>[] {
  if (hidden) return [];
  const found: Reminder<T>[] = [];
  for (const task of tasks) {
    if (!task.due_date || task.archived_at || task.category === 'done' || task.category === 'canceled') continue;
    for (const [kind, at] of [['eve', momentOf(addDays(task.due_date, -1), EVE_HOUR)], ['morning', momentOf(task.due_date, MORNING_HOUR)]] as const) {
      if (at > since && at <= until) found.push({ task, kind, at: at.toISOString() });
    }
  }
  return found.sort((a, b) => a.at.localeCompare(b.at));
}
