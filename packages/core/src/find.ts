/**
 * Finding by words, the same in the app and in the command. First every word as written (a word finds the words that
 * start with it); without anything, every word forgiving a slip of the finger; still without anything, some of the
 * words. A word finds the others of its root («vuelos», «vuelo»). A few words are not looked for but filter:
 * «bloqueadas», «empezadas», «por hacer», «para lanzar», «de <proyecto>», «hechas esta semana».
 */

/** Lower case and without accents: «Pagó» and «pago» are the same word. */
export const fold = (text: string): string => text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
export const wordsOf = (text: string): string[] => fold(text).match(/[\p{L}\p{N}]+/gu) ?? [];

/** Endings of Spanish words, the longest first: «vuelos», «vuelo»; «conciliación», «conciliar»; «bloqueadas», «bloqueo». */
const ENDINGS = [
  'amientos', 'imientos', 'amiento', 'imiento', 'aciones', 'iciones', 'ciones', 'idades', 'adoras', 'adores', 'acion', 'icion', 'idad', 'mente', 'adora', 'ador', 'ables', 'ibles', 'able', 'ible',
  'istas', 'ista', 'ismos', 'ismo', 'antes', 'ante', 'iendo', 'ando', 'cion', 'ados', 'adas', 'idos', 'idas', 'ado', 'ada', 'ido', 'ida', 'ar', 'er', 'ir', 'os', 'as', 'es', 's', 'o', 'a', 'e',
];

/**
 * The root of a word, already folded, without the ending that changes between singular and plural, masculine and
 * feminine, or a verb and its noun: the same for «vuelo» and «vuelos», «camión» and «camiones». Short words and
 * numbers stay as they are. Index and search use the same one.
 */
export function stem(word: string): string {
  if (/^\d+$/.test(word)) return word;
  const root = word.replace(/z$/, 'c');
  if (root.length < 4) return root;
  for (const ending of ENDINGS) if (root.endsWith(ending) && root.length - ending.length >= 3) return root.slice(0, -ending.length);
  return root;
}

export interface FindFilters {
  blocked?: true;
  launch?: true;
  open?: true;
  /** In progress: «empezadas», «en curso». A column of Jira between the first and the last counts. */
  started?: true;
  /** Not started yet: «por hacer», «sin empezar». */
  todo?: true;
  /** Finished; between those instants when a time was said. */
  done?: { since: string | null; until: string | null };
  /** The id of the project named after «de» or «en». */
  project?: string;
}

export interface FindQuery {
  words: string[];
  filters: FindFilters;
  /** Every word, filters included: when the filters leave nothing, they may be part of a title («Hecha en casa»). */
  all: string[];
}

/** A project as it can be named: its name and code, and the ones it had before. */
export interface NamedProject {
  id: string;
  names: string[];
}

const BLOCKED = new Set(['bloqueada', 'bloqueadas', 'bloqueado', 'bloqueados', 'esperando', 'trabada', 'trabadas']);
const DONE = new Set(['hecha', 'hechas', 'hecho', 'hechos', 'terminada', 'terminadas', 'terminado', 'terminados', 'cerrada', 'cerradas', 'cerrado', 'cerrados', 'finalizada', 'finalizadas']);
const OPEN = new Set(['pendiente', 'pendientes', 'abierta', 'abiertas', 'abierto', 'abiertos']);
const STARTED = new Set(['empezada', 'empezadas', 'empezado', 'empezados', 'comenzada', 'comenzadas', 'iniciada', 'iniciadas']);
/** After «en»: «en curso», «en marcha», «en progreso». */
const GOING = new Set(['curso', 'marcha', 'progreso']);
/** Said around the filters, they name nothing to look for. */
const NOISE = new Set(['tarea', 'tareas', 'la', 'las', 'el', 'los', 'mis', 'que', 'estan', 'son', 'y', 'con', 'para', 'del', 'de', 'en']);

const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const plus = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

/** The time said after a finished word, in the local days of `now`. Weeks start on Monday. */
function timeAt(words: string[], i: number, now: Date): { span: { since: string; until: string | null }; used: number } | null {
  const [a, b, c] = [words[i], words[i + 1], words[i + 2]];
  const today = midnight(now);
  const monday = plus(today, -((today.getDay() + 6) % 7));
  const month = new Date(today.getFullYear(), today.getMonth(), 1);
  const span = (since: Date, until: Date | null = null) => ({ since: since.toISOString(), until: until && until.toISOString() });
  if (a === 'hoy') return { span: span(today), used: 1 };
  if (a === 'ayer') return { span: span(plus(today, -1), today), used: 1 };
  if (a === 'esta' && b === 'semana') return { span: span(monday), used: 2 };
  if (a === 'este' && b === 'mes') return { span: span(month), used: 2 };
  if (a === 'semana' && b === 'pasada') return { span: span(plus(monday, -7), monday), used: 2 };
  if (a === 'la' && b === 'semana' && c === 'pasada') return { span: span(plus(monday, -7), monday), used: 3 };
  if (a === 'mes' && b === 'pasado') return { span: span(new Date(today.getFullYear(), today.getMonth() - 1, 1), month), used: 2 };
  if (a === 'el' && b === 'mes' && c === 'pasado') return { span: span(new Date(today.getFullYear(), today.getMonth() - 1, 1), month), used: 3 };
  return null;
}

/** The project the next words name, the longest name first: «de Club de Lectura» before «de Club». */
function projectAt(words: string[], i: number, projects: readonly NamedProject[]): { id: string; used: number } | null {
  let best: { id: string; used: number } | null = null;
  for (const project of projects)
    for (const name of project.names) {
      const parts = wordsOf(name);
      if (!parts.length || parts.some((part, k) => words[i + k] !== part)) continue;
      if (!best || parts.length > best.used) best = { id: project.id, used: parts.length };
    }
  return best;
}

export function parseQuery(text: string, projects: readonly NamedProject[] = [], now = new Date()): FindQuery {
  const words = wordsOf(text);
  const filters: FindFilters = {};
  const rest: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    if (BLOCKED.has(word) || (word === 'en' && words[i + 1] === 'espera')) {
      filters.blocked = true;
      if (word === 'en') i++;
    } else if (word === 'para' && (words[i + 1] === 'lanzar' || words[i + 1] === 'lanzamiento' || (words[i + 1] === 'el' && words[i + 2] === 'lanzamiento'))) {
      filters.launch = true;
      i += words[i + 1] === 'el' ? 2 : 1;
    } else if (STARTED.has(word) || (word === 'en' && GOING.has(words[i + 1]!))) {
      filters.started = true;
      if (word === 'en') i++;
    } else if ((word === 'por' && words[i + 1] === 'hacer') || (word === 'sin' && (words[i + 1] === 'empezar' || words[i + 1] === 'comenzar'))) {
      filters.todo = true;
      i++;
    } else if (OPEN.has(word)) filters.open = true;
    else if (DONE.has(word)) {
      const time = timeAt(words, i + 1, now);
      filters.done = time ? time.span : { since: null, until: null };
      if (time) i += time.used;
    } else if ((word === 'de' || word === 'del' || word === 'en') && !filters.project && projectAt(words, i + 1, projects)) {
      const found = projectAt(words, i + 1, projects)!;
      filters.project = found.id;
      i += found.used;
    } else if (word === 'de' && words[i + 1] === 'lanzamiento') {
      filters.launch = true;
      i++;
    } else rest.push(word);
  }
  // Without a filter every word is looked for: «el faro».
  return { words: Object.keys(filters).length ? rest.filter((word) => !NOISE.has(word)) : rest, filters, all: words };
}

/** How many slips a word forgives: none in short words, one up to seven letters, two after. Numbers are exact. */
export const slips = (word: string): number => (/^\d+$/.test(word) || word.length < 4 ? 0 : word.length < 8 ? 1 : 2);

/** Edits from one word to the other, a swap of two letters being one; `max + 1` as soon as it is more than `max`. */
export function distance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let before: number[] = [];
  let last = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let least = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let d = Math.min(last[j]! + 1, row[j - 1]! + 1, last[j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, before[j - 2]! + 1);
      row.push(d);
      least = Math.min(least, d);
    }
    if (least > max) return max + 1;
    before = last;
    last = row;
  }
  return last[b.length]!;
}

/** The word as typed, or with slips, is the word or the start of it. */
export function near(word: string, token: string): boolean {
  const max = slips(word);
  if (!max || token.length < word.length - max) return false;
  for (let n = word.length - 1; n <= word.length + 1; n++) if (n <= token.length && n > 0 && distance(word, token.slice(0, n), max) <= max) return true;
  return false;
}

/** 1 the same word, .8 the start of one, .7 the same root («vuelos» in «vuelo»), .5 with slips, 0 not there. */
export function wordIn(word: string, tokens: readonly string[], typos: boolean, stems: readonly string[] = tokens.map(stem), root = stem(word)): number {
  let best = 0;
  tokens.forEach((token, i) => {
    if (best === 1) return;
    if (token === word) best = 1;
    else if (token.startsWith(word)) best = Math.max(best, 0.8);
    else if (best < 0.7 && root.length >= 3 && stems[i] === root) best = 0.7;
    else if (typos && best < 0.5 && near(word, token)) best = 0.5;
  });
  return best;
}

/** What a thing is found by, already split in words, with the root of each. The title weighs more than a note. */
export interface FindField {
  tokens: string[];
  stems: string[];
  weight: number;
}
export function field(text: string | null | undefined, weight = 1): FindField {
  const tokens = wordsOf(text ?? '');
  return { tokens, stems: tokens.map(stem), weight };
}

export interface Ranked<T> {
  item: T;
  score: number;
  /** How many of the words it has. */
  found: number;
}

/**
 * Every word in each thing, then forgiving slips, then some of the words. `more` adds what was found elsewhere
 * (the text of a task, kept by the server), as the score of each word. `some` says the last way was needed.
 */
export function rank<T>(
  items: readonly T[],
  fieldsOf: (item: T) => readonly FindField[],
  words: readonly string[],
  more?: (item: T, word: number, typos: boolean) => number,
): { hits: Ranked<T>[]; some: boolean } {
  const fields = items.map(fieldsOf);
  const roots = words.map(stem);
  const pass = (typos: boolean) =>
    items.map((item, n) => {
      let score = 0;
      let found = 0;
      words.forEach((word, w) => {
        let best = more?.(item, w, typos) ?? 0;
        for (const one of fields[n]!) best = Math.max(best, wordIn(word, one.tokens, typos, one.stems, roots[w]) * one.weight);
        score += best;
        if (best > 0) found++;
      });
      return { item, score, found };
    });
  const order = (a: Ranked<T>, b: Ranked<T>) => b.found - a.found || b.score - a.score;
  const exact = pass(false).filter((x) => x.found === words.length);
  if (exact.length) return { hits: exact.sort(order), some: false };
  const loose = pass(true);
  const all = loose.filter((x) => x.found === words.length);
  if (all.length || words.length < 2) return { hits: all.sort(order), some: false };
  const least = Math.ceil(words.length / 2);
  return { hits: loose.filter((x) => x.found >= least).sort(order), some: true };
}

/** What the filters look at in a task. */
export interface Filterable {
  project_id: string;
  blocked: boolean;
  for_launch: boolean;
  /** Open, done or canceled. */
  category: string;
  /** When it was finished, or reached its finished column. */
  closed_at: string | null;
  /** Begun, also when only a part of it is: by default, in progress. */
  started?: boolean;
}

export function passes(t: Filterable, filters: FindFilters): boolean {
  const done = filters.done;
  return (
    (!filters.project || t.project_id === filters.project) &&
    (!filters.blocked || t.blocked) &&
    (!filters.launch || t.for_launch) &&
    (!filters.open || (t.category !== 'done' && t.category !== 'canceled')) &&
    (!filters.started || (t.started ?? t.category === 'doing')) &&
    (!filters.todo || ((t.category === 'todo' || t.category === 'backlog') && !t.started)) &&
    (!done || (t.category === 'done' && (!done.since || (!!t.closed_at && t.closed_at >= done.since)) && (!done.until || (!!t.closed_at && t.closed_at < done.until))))
  );
}

/** Only the project: pages and comments of it still count. Any other filter is about tasks. */
export const tasksOnly = (filters: FindFilters): boolean => Object.keys(filters).some((key) => key !== 'project');
