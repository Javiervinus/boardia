import { addDays, newId, UnreachableError, distance, field, fold, parseDue, parseQuery, passes, rank, slips, stem, tasksOnly, WEEKDAYS, whenText, wordIn, wordsOf, type FindField, type JiraFound, type SearchHit, type Task } from '@task-board/core';
import { addTask, go, pick, seeNew } from './actions.ts';
import { blocked, columns, external, filterableOf, FILTERS, halves, inboxOf, jiraItemOf, keysOf, lifeProjects, namedProjects, nameOf, newsOf, onBoard, opened, outside, taskFields, taskOf, viewOf, where } from './derive.ts';
import type { IconName } from './icons.tsx';
import { homeProject, isLife, openLife, today, unseenHere } from './life.ts';
import { lastUsed, newFolder, remember, spaceOf, takes } from './list.ts';
import { closePopup, popupOpen } from './menu.ts';
import { platform, type FloatSaved } from './platform/index.ts';
import { openSettings } from './settings.ts';
import { S, saveLife, update, type BoardFilter, type Center } from './store.ts';
import { s } from './strings/index.ts';
import { hold, drop } from './outbox.ts';
import { denied, send, toast, whyRead } from './sync.ts';
import { days } from './words.ts';

// Round 9c: search and create, in the middle. The field and the «+» stay in the bar; a click or ⌘K, ⌘N brings them to
// the front over a blurred board. One panel, two modes: Buscar finds tasks, Jira, pages, projects and filters; Crear
// writes a task with its chips. Here is what it shows and what it does; the panel draws it and moves.

export type DocType = 'task' | 'jira' | 'vida' | 'page' | 'proj' | 'vproj' | 'filter' | 'act' | 'text' | 'make' | 'remote';
export type FilterId = Exclude<BoardFilter['id'], 'text'>;

/** One row he can find. */
export interface Doc {
  /** The same thing keeps its key while he types: the selection stays on it. */
  k: string;
  type: DocType;
  title: string;
  /** The place, then its state: the place is what gets cut. */
  ctx: string;
  id?: string;
  project?: string;
  filter?: FilterId;
  q?: string;
  remote?: JiraFound;
  icon?: IconName;
  run?: () => void;
  /** Where the words are looked for. */
  fields: FindField[];
  /** What the bold marks: the title only. */
  done?: boolean;
  bonus?: number;
}

export type Line = { h: string } | { line: 'fix' | 'near' | 'none' | 'down' | 'wait' | 'plain'; text: string; bold?: string } | { d: Doc; n: number; words?: string[] };
export interface Results {
  items: Line[];
  opts: Doc[];
  say: string;
  pick: number;
  none: boolean;
}
/** What «Por significado» can do on this board. `none`: offline or without a server, nothing is said. */
export type Sem = 'none' | 'missing' | 'down' | 'prep' | 'on';
export interface Remote {
  /** The text Jira answered for. */
  q: string;
  list: Doc[];
  down: boolean;
}

export const FILTER_IC: Record<BoardFilter['id'], IconName> = { blocked: 'block', launch: 'launch', late: 'clock', text: 'search' };
const FILTER_TEXT = { blocked: s.center.blocked, launch: s.center.launchF, late: s.center.lateF } satisfies Record<FilterId, { name: string; say: string; about: string }>;
export const filterAbout = (id: FilterId): string => FILTER_TEXT[id].about;
export const mod = (): string => (platform.os === 'mac' ? '⌘' : 'Ctrl+');
export const enterKey = (): string => (platform.os === 'mac' ? '↩' : 'Enter');
export const escKey = (): string => (platform.os === 'mac' ? 'esc' : 'Esc');

const MEANT = { tasks: 6, pages: 3, projects: 3, actions: 2, cached: 4, remote: 3, near: 5, recent: 5 } as const;

// What he opened in this session, newest first. Not kept: a new session starts from «Dónde quedaste».
let recent: string[] = [];
export const noteRecent = (k: string): void => void (recent = [k, ...recent.filter((x) => x !== k)].slice(0, MEANT.recent));

const running = () => S.projects.filter((p) => p.project.status !== 'paused');
const stateName = (t: Task): string => (blocked(t) ? s.center.wait : opened(t) && t.due_date && days(t.due_date) > 0 ? s.center.late : t.status);
const lifeState = (t: Task): string => (t.category === 'done' ? t.status : blocked(t) ? s.center.wait : t.due_date && days(t.due_date) > 0 ? s.center.late : t.category === 'doing' ? t.status : s.center.todo);
export const areaOf = (projectId: string): string => spaceOf(viewOf(projectId)?.project.space_id)?.name ?? '';

function taskDoc(t: Task): Doc | null {
  if (t.category === 'canceled' || unseenHere(t.project_id)) return null;
  const done = !opened(t);
  if (external(t)) {
    const item = jiraItemOf(t);
    if (!S.jira || !item) return null;
    return { k: `j:${t.id}`, type: 'jira', id: t.id, project: t.project_id, title: t.title || s.app.untitled, ctx: `${t.key} · ${item.status}`, fields: taskFields(t), done: item.category === 'done' };
  }
  if (outside(t)) return null;
  if (isLife(t.project_id)) return { k: `v:${t.id}`, type: 'vida', id: t.id, project: t.project_id, title: t.title || s.app.untitled, ctx: `${nameOf(t.project_id) || s.life.name} · ${lifeState(t)}`, fields: [...taskFields(t), field('vida')], done };
  const area = (S.pick.includes(t.project_id) ? 0.3 : 0) - (done ? 0.6 : 0);
  return { k: `t:${t.id}`, type: 'task', id: t.id, project: t.project_id, title: t.title || s.app.untitled, ctx: `${nameOf(t.project_id)} · ${stateName(t)}`, fields: taskFields(t), done, bonus: area };
}

/** The actions of the old «Ir a», but «Tarea nueva»: that is Crear. */
function actions(): Doc[] {
  const act = (k: string, title: string, icon: IconName, run: () => void): Doc => ({ k: `a:${k}`, type: 'act', title, ctx: s.center.action, icon, run, fields: [field(title, 3)] });
  return [
    act('project', s.list.newProject, 'plus', () => void import('./ui/ProjectForm.tsx').then((x) => x.newProject())),
    act('folder', s.list.newFolder, 'folder', newFolder),
    act('pair', s.find.pair, 'phone', () => openSettings('devices', 'pair')),
    act('copy', s.find.copy, 'copies', () => openSettings('copies', 'now')),
    act('copies', s.find.copies, 'copies', () => openSettings('copies')),
    act('move', s.find.move, 'away', () => openSettings('move')),
    act('links', s.find.links, 'plug', () => openSettings('links')),
    act('disk', s.find.disk, 'disk', () => openSettings('disk')),
    act('board', s.find.board, 'grid', () => go('board')),
  ];
}

export function filterDocs(): Doc[] {
  return (Object.keys(FILTER_TEXT) as FilterId[]).map((id) => {
    const f = FILTER_TEXT[id];
    return { k: `f:${id}`, type: 'filter', filter: id, title: f.name, ctx: s.center.count(onBoard(FILTERS[id])), icon: FILTER_IC[id], fields: [field(`${f.name} ${f.say}`, 3), field('filtro')] };
  });
}

/** Everything he can find. Search looks in every project, not only the ones picked on the board. */
interface Pool {
  tasks: Doc[];
  pages: Doc[];
  projects: Doc[];
  acts: Doc[];
  byKey: Map<string, Doc>;
}
const pools = new WeakMap<ReadonlyMap<string, Task>, { projects: unknown; hide: boolean; jira: unknown; pool: Pool }>();
export function pool(): Pool {
  const last = pools.get(S.tasks);
  if (last && last.projects === S.projects && last.hide === S.life.hide && last.jira === S.jira) return last.pool;
  const tasks = [...S.tasks.values()].sort((a, b) => newsOf(b).localeCompare(newsOf(a))).flatMap((t) => taskDoc(t) ?? []);
  const seen = running().filter((p) => !unseenHere(p.project.id));
  const pages = seen.flatMap((p) => (p.pages ?? []).map((page): Doc => ({ k: `g:${page.id}`, type: 'page', id: page.id, project: p.project.id, title: page.title || s.app.untitled, ctx: `${p.project.name} · ${s.center.page}`, icon: 'doc', fields: [field(page.title, 3), field(p.project.name)] })));
  const projects = seen.map((p): Doc => {
    const life = isLife(p.project.id);
    const area = areaOf(p.project.id);
    return {
      k: `p:${p.project.id}`,
      type: life ? 'vproj' : 'proj',
      id: p.project.id,
      project: p.project.id,
      title: p.project.name,
      ctx: life ? s.center.lifeProject : area ? `${s.center.project} · ${area}` : s.center.project,
      fields: [field(p.project.name, 3), field([p.project.key, ...(p.project.former ?? [])].join(' '), 3), field(`${area} ${life ? 'vida' : ''}`)],
    };
  });
  const acts = actions();
  const byKey = new Map([...tasks, ...pages, ...projects, ...acts].map((d) => [d.k, d]));
  const made = { tasks, pages, projects, acts, byKey };
  pools.set(S.tasks, { projects: S.projects, hide: S.life.hide, jira: S.jira, pool: made });
  return made;
}

/** Every word lands exactly somewhere, without a typo. */
const exactly = (d: Doc, words: readonly string[]) => words.every((w) => d.fields.some((f) => wordIn(w, f.tokens, false, f.stems) > 0));
/** At the start of a word, or the same word: the filter is what he means, not just a word that is in it. */
const strongly = (d: Doc, words: readonly string[]) => words.every((w) => d.fields.some((f) => wordIn(w, f.tokens, false, f.stems) >= 0.7));
const ranked = (list: readonly Doc[], words: readonly string[]): Doc[] => {
  if (!words.length) return [];
  const { hits, some } = rank(list, (d) => d.fields, words);
  if (some) return [];
  return hits.map((x) => ({ d: x.item, n: x.score + (x.item.bonus ?? 0) })).sort((a, b) => b.n - a.n).map((x) => x.d);
};

/** The tasks a text finds, by the same rules as the board and the command, with filter words. */
function rankTasks(list: readonly Doc[], text: string): Doc[] {
  const asked = parseQuery(text, namedProjects());
  const look = (words: string[], filters: typeof asked.filters) => {
    const allowed = Object.keys(filters).length ? list.filter((d) => { const t = taskOf(d.id); return !!t && (tasksOnly(filters) ? passes(filterableOf(t), filters) : !filters.project || t.project_id === filters.project); }) : list;
    return words.length ? ranked(allowed, words) : allowed.slice();
  };
  let found = look(asked.words, asked.filters);
  // «Hecha en casa» may be a title, not a filter.
  if (!found.length && asked.words.length && Object.keys(asked.filters).length) found = look(asked.all, {});
  return found;
}

/** A typo: the closest word of the titles, one letter off (two in long words). Only when nothing was found as typed. */
export function fixOf(text: string, docs: readonly Doc[]): string | null {
  const vocab = new Map<string, number>();
  for (const d of docs) for (const w of d.fields[0]?.tokens ?? []) vocab.set(w, (vocab.get(w) ?? 0) + 1);
  const known = [...vocab.keys()];
  let changed = false;
  const out = wordsOf(text).map((w) => {
    if (w.length < 4 || wordIn(w, known, false) > 0) return w;
    const most = slips(w);
    let best: string | null = null;
    let bd = most + 1;
    let bn = 0;
    for (const [v, n] of vocab) {
      if (Math.abs(v.length - w.length) > most) continue;
      const d = distance(w, v, most);
      if (d < bd || (d === bd && n > bn)) [best, bd, bn] = [v, d, n];
    }
    if (best && bd <= most) {
      changed = true;
      return best;
    }
    return w;
  });
  return changed ? out.join(' ') : null;
}

/** Where a new task goes: the open project, Vida on its page, «Por ordenar» elsewhere and over other apps. */
export function startIn(float = false): string | undefined {
  const inbox = inboxOf()?.project.id;
  if (float) return inbox ?? lastUsed();
  if (where() === 'life' && !S.life.hide && homeProject()) return homeProject()!.project.id;
  const one = S.pick.length === 1 ? S.pick[0] : undefined;
  return one && (takes(one) || viewOf(one)?.project.is_inbox) ? one : (inbox ?? lastUsed());
}
/** Somewhere a task can be made from here. */
export const canHold = (id: string | undefined): boolean => !!id && (takes(id) || !!viewOf(id)?.project.is_inbox || (isLife(id) && !S.life.hide));

/** A hit of the server that this app knows, for what the words mean. Vida hidden drops them before they are drawn. */
export function meantDoc(hit: SearchHit): Doc | null {
  const p = pool();
  if (hit.type === 'task') {
    const t = taskOf(hit.id);
    return t ? (p.byKey.get(`t:${t.id}`) ?? p.byKey.get(`v:${t.id}`) ?? p.byKey.get(`j:${t.id}`) ?? null) : null;
  }
  if (hit.type === 'project') return p.byKey.get(`p:${hit.id}`) ?? null;
  if (hit.type === 'page') return p.byKey.get(`g:${hit.id}`) ?? null;
  return null;
}

export function remoteDoc(x: JiraFound): Doc {
  return { k: `r:${x.key}`, type: 'remote', remote: x, title: x.title, ctx: `${x.key} · ${x.status} · ${s.center.onlyJira}`, fields: [field(x.title, 3), field(x.key, 3)], done: x.category === 'done' };
}

export interface Ask {
  q: string;
  sem: Sem;
  /** What the server found by meaning for this text; null while it has not answered. */
  meant: Doc[] | null;
  /** The text waited long enough for «Buscando por significado…» under exact results. */
  late: boolean;
  remote: Remote | null;
  /** Jira is asked: it is connected and the app is online. */
  jira: boolean;
  makeIn: string;
}

/** The list: what he typed, grouped. Nothing above moves when Jira or «Por significado» arrive at the end. */
export function results(a: Ask): Results {
  const q = a.q.trim();
  const items: Line[] = [];
  const opts: Doc[] = [];
  const head = (h: string) => items.push({ h });
  const line = (kind: Extract<Line, { line: string }>['line'], text: string, bold?: string) => items.push({ line: kind, text, ...(bold ? { bold } : {}) });
  const add = (d: Doc, words?: string[]) => {
    items.push({ d, n: opts.length, ...(words ? { words } : {}) });
    opts.push(d);
  };
  const p = pool();
  const filters = filterDocs();
  if (!q) {
    const seen = new Set<string>();
    const rec: Doc[] = [];
    const push = (d: Doc | undefined) => d && !seen.has(d.k) && rec.length < MEANT.recent && (seen.add(d.k), rec.push(d));
    for (const k of recent) push(p.byKey.get(k));
    for (const t of halves()) push(p.byKey.get(`t:${t.id}`) ?? p.byKey.get(`j:${t.id}`));
    if (rec.length) {
      head(s.center.recent);
      rec.forEach((d) => add(d));
    }
    head(s.center.filters);
    filters.forEach((d) => add(d));
    return { items, opts, say: S.life.hide ? s.center.lifeHidden : s.center.typeToFind(mod()), pick: 0, none: false };
  }
  const local = p.tasks.filter((d) => d.type !== 'jira');
  const cachedAll = p.tasks.filter((d) => d.type === 'jira');
  let words = wordsOf(q);
  const findAll = (text: string, w: string[]) => ({ tasks: rankTasks(local, text), pages: ranked(p.pages, w), projects: ranked(p.projects, w), filters: ranked(filters, w) });
  let found = findAll(q, words);
  let fix: string | null = null;
  const any = (f: typeof found) => [...f.tasks, ...f.pages, ...f.projects, ...f.filters];
  // Found only with a typo, or not found: try the closest words of the titles, and say with what.
  const taskWords = parseQuery(q, namedProjects()).words;
  const exact = (f: typeof found) => !taskWords.length || f.tasks.some((d) => exactly(d, taskWords)) || [...f.pages, ...f.projects, ...f.filters].some((d) => exactly(d, words));
  if (!any(found).length || !exact(found)) {
    const f = fixOf(q, [...local, ...p.pages, ...p.projects]);
    if (f) {
      const again = findAll(f, wordsOf(f));
      if (any(again).length) [found, fix] = [again, f];
    }
  }
  if (fix) words = wordsOf(fix);
  // Only what matched as typed (or as corrected) is shown, so every row can bold what matched. «ppag» alone finds nothing, like the prototype.
  const tw = fix ? parseQuery(fix, namedProjects()).words : taskWords;
  const keep = (l: Doc[], w: readonly string[]) => l.filter((d) => exactly(d, w) || exactly(d, words));
  found = { tasks: tw.length ? keep(found.tasks, tw) : found.tasks, pages: keep(found.pages, words), projects: keep(found.projects, words), filters: keep(found.filters, words) };
  const acts = ranked(p.acts, wordsOf(q)).filter((d) => exactly(d, wordsOf(q))).slice(0, MEANT.actions);
  const cached = a.jira || S.jira ? ranked(cachedAll, words).filter((d) => exactly(d, words)).slice(0, MEANT.cached) : [];
  const tasks = found.tasks.slice(0, MEANT.tasks);
  const pages = found.pages.slice(0, MEANT.pages);
  const projects = found.projects.slice(0, MEANT.projects);
  const strong = found.filters.filter((d) => strongly(d, words));
  const weak = found.filters.filter((d) => !strong.includes(d));
  const fq = fix ?? q;
  const n = onBoard(() => true, fq);
  const text: Doc | null = n ? { k: `x:${fq}`, type: 'text', q: fq, title: s.center.filterText(fq), ctx: s.center.count(n), icon: 'filter', fields: [] } : null;
  const make: Doc = { k: 'm:', type: 'make', title: s.center.makeRow(q), ctx: a.makeIn ? s.center.makeIn(a.makeIn) : '', icon: 'plus', fields: [] };
  if (fix) line('fix', s.center.fixed, `«${fix}»`);
  // By meaning answers by itself, later. With exact results it is the last group, under Jira; with none, it goes first and Crear goes last.
  const none = !tasks.length && !pages.length && !projects.length && !found.filters.length && !acts.length && !cached.length;
  const semOn = a.sem === 'on' || a.sem === 'prep';
  const got = semOn && a.meant !== null;
  const near = (have: Set<string>) => (got ? a.meant!.filter((d) => !have.has(d.k)).slice(0, a.sem === 'prep' ? 1 : MEANT.near) : []);
  const off = a.sem === 'down' ? s.center.meaningDown : a.sem === 'missing' ? s.center.meaningOff : a.sem === 'prep' ? s.center.meaningPrep : '';
  let pickAt = 0;
  let nl: Doc[] = [];
  if (none) {
    nl = near(new Set());
    if (semOn && !got) line('wait', s.center.seeking);
    else if (nl.length) {
      line('near', s.center.near);
      if (a.sem === 'prep') line('near', s.center.meaningPrep);
      nl.forEach((d) => add(d));
    } else {
      line('none', s.center.none(q));
      if (off) line(a.sem === 'down' ? 'down' : 'plain', off);
    }
  } else {
    const fGroup = (l: Doc[]) => {
      head(s.center.filters);
      l.forEach((d) => add(d, words));
      if (text) add(text);
    };
    if (strong.length) fGroup(strong);
    if (tasks.length) (head(s.center.tasks), tasks.forEach((d) => add(d, words)));
    if (pages.length) (head(s.center.pages), pages.forEach((d) => add(d, words)));
    if (projects.length) (head(s.center.projects), projects.forEach((d) => add(d, words)));
    if (!strong.length && (weak.length || text)) fGroup(weak);
    head(s.center.actions);
    add(make);
    acts.forEach((d) => add(d, wordsOf(q)));
  }
  if (a.jira || (S.jira && cached.length)) {
    const r = a.remote;
    const down = !!r?.down || S.jira?.error === 'down';
    const answered = !!r && r.q === q;
    if (down) {
      head(s.center.jira);
      line('down', s.center.jiraDown);
      cached.forEach((d) => add(d, words));
    } else if (a.jira && !answered) {
      head(s.center.jira);
      cached.forEach((d) => add(d, words));
      line('wait', s.center.jiraSeeking);
    } else {
      const have = new Set(cached.map((d) => d.remote?.key ?? taskOf(d.id)?.key));
      const far = answered ? r!.list.filter((d) => !have.has(d.remote!.key)).slice(0, MEANT.remote) : [];
      if (cached.length || far.length) {
        head(s.center.jira);
        cached.forEach((d) => add(d, words));
        far.forEach((d) => add(d, words));
      }
    }
  }
  if (none) {
    const at = opts.length;
    head(s.center.create);
    add(make);
    pickAt = nl.length ? 0 : at;
  } else if (got) {
    const l = near(new Set(opts.map((d) => d.k)));
    if (l.length) (head(s.center.meaning), l.forEach((d) => add(d)));
  } else if (semOn && a.late) {
    head(s.center.meaning);
    line('wait', s.center.seeking);
  }
  return { items, opts, say: S.life.hide ? s.center.lifeHidden : '', pick: pickAt, none };
}

/** The part of a word that matched, in bold: the whole word, the start he typed, or inside a long word. */
export function marks(text: string, words: readonly string[] | undefined): Array<{ text: string; bold: boolean }> {
  if (!words?.length) return [{ text, bold: false }];
  const out: Array<{ text: string; bold: boolean }> = [];
  for (const [i, part] of text.split(/([^\p{L}\p{N}]+)/u).entries()) {
    if (!part) continue;
    if (i % 2) {
      out.push({ text: part, bold: false });
      continue;
    }
    const w = fold(part);
    let b: [number, number] | null = null;
    for (const q of words) {
      if (q === w || (q.length >= 3 && stem(q) === stem(w))) {
        b = [0, part.length];
        break;
      }
      if (w.startsWith(q)) {
        if (!b || q.length > b[1] - b[0]) b = [0, q.length];
        continue;
      }
      const at = q.length >= 4 ? w.indexOf(q) : -1;
      if (at >= 0 && !b) b = [at, at + q.length];
    }
    if (!b) out.push({ text: part, bold: false });
    else {
      if (b[0]) out.push({ text: part.slice(0, b[0]), bold: false });
      out.push({ text: part.slice(b[0], b[1]), bold: true });
      if (b[1] < part.length) out.push({ text: part.slice(b[1]), bold: false });
    }
  }
  return out;
}

// Crear.

export interface Draft {
  project: string | undefined;
  due: string | null;
  /** The date came from the words of the title. */
  got: boolean;
  /** He picked a date in the menu: the words no longer change it. */
  manual: boolean;
  /** The title without the date in words. */
  rest: string;
  status: string;
  label: string | null;
  title: string;
  note: string;
}
let kept: Draft | null = null;
export const keepDraft = (d: Draft | null): void => void (kept = d && d.title.trim() ? d : null);
export const takeDraft = (): Draft | null => {
  const d = kept;
  kept = null;
  return d && canHold(d.project) ? d : null;
};
const todoStatus = () => columns().find((c) => c.category === 'todo')?.id ?? columns()[0]?.id ?? 'todo';
export function newDraft(o: { project?: string | undefined; title?: string | undefined; float?: boolean } = {}): Draft {
  if (o.project == null && !o.title) {
    const d = takeDraft();
    // The box over the other apps keeps what he wrote, and always starts in «Por ordenar».
    if (d) return o.float ? { ...d, project: startIn(true) } : d;
  }
  const project = canHold(o.project) ? o.project : startIn(o.float);
  return read({ project, due: null, got: false, manual: false, rest: '', status: todoStatus(), label: null, title: o.title ?? '', note: '' });
}
/** The date in words, read again each time he types, until he picks one. */
export function read(d: Draft): Draft {
  if (d.manual) return d;
  const r = d.title.trim() ? parseDue(d.title, today()) : null;
  return { ...d, due: r?.due_date ?? null, got: !!r?.due_date, rest: r?.due_date ? r.title : '' };
}
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const MON = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const weekdayOf = (day: string) => new Date(`${day}T12:00`).getDay();
export function chipDate(day: string): string {
  const n = -days(day);
  return n === 0 ? s.center.today : n === 1 ? s.center.tomorrow : n > 1 && n < 7 ? capital(WEEKDAYS[weekdayOf(day)]!) : `${Number(day.slice(8))} ${MON[Number(day.slice(5, 7)) - 1]}`;
}
/** Hoy, mañana, el viernes and el lunes that come. */
export function dueChoices(): Array<{ name: string; day: string }> {
  const t = today();
  const ahead = (k: number) => addDays(t, (k - weekdayOf(t) + 7) % 7 || 7);
  const fri = ahead(5);
  const mon = ahead(1);
  return [
    { name: s.center.today, day: t },
    { name: s.center.tomorrow, day: addDays(t, 1) },
    { name: s.center.weekday('viernes', Number(fri.slice(8))), day: fri },
    { name: s.center.weekday('lunes', Number(mon.slice(8))), day: mon },
  ];
}
export const draftName = (id: string | undefined): string => (id ? nameOf(id) : '');

/** Why it cannot be written now, or empty. The box over the other apps writes even without the board: it keeps it here. */
export const whyMake = (float: boolean): string => (float && S.offline ? '' : whyRead());

/** What the box over the other apps says once the panel is gone: the window draws the line and decides where it goes. */
export type { FloatSaved } from './platform/index.ts';
export interface FloatHook {
  /** Saving: the window stays until it knows. */
  start(): void;
  /** Null: it could not be saved, and the box stays open with what he wrote. */
  end(saved: FloatSaved | null): void;
}
let floatHook: FloatHook | null = null;
export const whenFloatSaves = (hook: FloatHook | null): void => void (floatHook = hook);
/** Past this, the box does not wait for the board: the task stays on this computer and goes when it can. */
export const FLOAT_WAIT = 1200;

/** Saved: the panel goes away and the toast says where it landed, with «Ver». */
export async function saveDraft(d: Draft, float: boolean): Promise<boolean> {
  const raw = d.title.trim();
  if (!raw || !d.project || (!float && denied())) return false;
  const title = capital((d.got && d.rest ? d.rest : raw).replace(/\s+/g, ' ').trim());
  const when = d.due ? whenText(d.due, today()) : '';
  const life = isLife(d.project);
  const input = {
    project: d.project,
    title,
    first: true,
    ...(d.due ? { due_date: d.due } : {}),
    ...(d.status !== todoStatus() ? { status: d.status } : {}),
    ...(!life && d.label ? { labels: [d.label] } : {}),
    ...(!life && d.note.trim() ? { description: d.note.trim() } : {}),
  };
  if (float) return saveFloat({ ...input, id: newId() }, life ? s.center.savedIn(s.life.name, when) : s.center.savedIn(nameOf(d.project), when));
  const task = await addTask(input);
  if (!task) return false;
  if (life) {
    if (!S.life.warned) {
      update(() => (S.life.warned = true));
      saveLife({ hide: S.life.hide, warned: true });
    }
    toast(s.center.savedIn(s.life.name, when), s.center.see, () => openLife(task.id));
    return true;
  }
  remember(d.project);
  toast(s.center.savedIn(nameOf(d.project), when), s.center.see, () => seeNew(task.id));
  return true;
}

/**
 * From the box: without the board, or if it is slow to answer, the task stays on this computer and goes when it
 * answers, in order, with the same id so it is never made twice. The board window shows it when it arrives.
 */
async function saveFloat(input: Parameters<typeof hold>[0] & { project: string }, said: string): Promise<boolean> {
  const hook = floatHook;
  hook?.start();
  const away = () => {
    hold(input);
    hook?.end({ text: s.center.savedAway });
    return true;
  };
  if (S.offline) return away();
  const sent = send('createTask', input);
  sent.catch(() => {});
  let timer = 0;
  const slow = new Promise<null>((ok) => (timer = window.setTimeout(() => ok(null), FLOAT_WAIT)));
  try {
    const task = await Promise.race([sent, slow]);
    clearTimeout(timer);
    if (!task) {
      // It may still arrive: then it no longer waits here.
      sent.then(() => drop(input.id), () => {});
      return away();
    }
    if (!isLife(input.project)) remember(input.project);
    hook?.end({ text: said, see: task.id, project: input.project });
    return true;
  } catch (error) {
    clearTimeout(timer);
    if (error instanceof UnreachableError) return away();
    hook?.end(null);
    return false;
  }
}

// The panel, from anywhere.

/** The mounted panel moves itself: it closes with its animation, and swaps modes in place. */
export interface Live {
  close(o?: CloseOptions): void;
  swap(mode: Center['mode'], o?: { title?: string }): void;
}
export interface CloseOptions {
  /** After an action: it only fades, and the focus does not go back unless `back`. */
  act?: boolean;
  back?: boolean;
  quick?: boolean;
}
let live: Live | null = null;
export const mount = (l: Live | null): void => void (live = l);
/** A panel on its way out: a new one ends it at once. */
let ending: (() => void) | null = null;
export const ends = (f: (() => void) | null): void => void (ending = f);
/** Where the focus goes back when it closes. Opened from the bar: to the bar. With a shortcut: where it was. */
let back: HTMLElement | null = null;
export const backTo = (): HTMLElement | null => back;

export interface OpenOptions {
  src?: 'field' | 'add' | null;
  q?: string;
  project?: string | undefined;
  title?: string;
  float?: boolean;
  /** Opened with the pointer, from the bar: the focus goes back to the bar. */
  click?: boolean;
}
let count = 0;
export function openCenter(mode: Center['mode'], o: OpenOptions = {}): void {
  if (centerOpen()) {
    if (!S.center!.float && S.center!.mode !== mode) live?.swap(mode, o.title != null ? { title: o.title } : {});
    return;
  }
  ending?.();
  if (!o.float && (where() === 'blank' || S.mode !== 'ready')) return;
  // The box over the other apps says why in its own foot: it has no toast.
  if (mode === 'make' && !o.float && denied()) return;
  closePopup();
  const src = o.float ? null : o.src === undefined ? (mode === 'find' ? 'field' : 'add') : o.src;
  const bar = src === 'field' ? document.getElementById('search') : src === 'add' ? document.getElementById('add') : null;
  const active = document.activeElement as HTMLElement | null;
  back = !o.click && active && active !== document.body ? active : bar;
  const c: Center = { mode, src, q: mode === 'find' ? (o.q ?? '') : '', project: o.project, title: o.title, float: !!o.float, n: ++count };
  update(() => (S.center = c));
}
export const closeCenter = (o: CloseOptions = {}): void => (live ? live.close(o) : void (S.center && update(() => (S.center = null))));
export const swapCenter = (mode: Center['mode']): void => live?.swap(mode);
/** Open and not on its way out. */
export const centerOpen = (): boolean => !!S.center && !ending;
/** ⌘K: opens Buscar, closes it, or goes from Crear to Buscar. */
export function toggleFind(): void {
  if (S.center?.float) return;
  if (!centerOpen()) return openCenter('find');
  if (S.center!.mode === 'find') closeCenter();
  else swapCenter('find');
}
/** The keys of the window while the panel is open: they come before anything else. True when it took the key. */
export function centerKey(e: KeyboardEvent): boolean {
  if (!centerOpen() || e.defaultPrevented) return false;
  const k = e.key.toLowerCase();
  const cmd = platform.os === 'mac' ? e.metaKey : e.ctrlKey;
  const take = (what: () => void) => {
    e.preventDefault();
    e.stopPropagation();
    what();
    return true;
  };
  if (e.key === 'Escape') return popupOpen() ? false : take(() => closeCenter());
  if (S.center!.float || !cmd || e.altKey || e.shiftKey) return false;
  if (k === 'n') return take(() => swapCenter('make'));
  if (k === 'f') return take(() => swapCenter('find'));
  if (k === 'k') return take(toggleFind);
  return false;
}

/** A filter closes the panel and leaves the board filtered, with a pill and its × in the bar. Esc also takes it off. */
export function setFilter(f: BoardFilter): void {
  const was = S.filter;
  update(() => {
    if (was?.id === 'text' && f.id !== 'text') S.q = '';
    if (f.id === 'text') S.q = f.q ?? '';
    S.filter = f;
  });
  if (where() !== 'board') go('board');
  // go() clears the text: give it back.
  if (f.id === 'text' && S.q !== f.q) update(() => ((S.q = f.q ?? ''), (S.filter = f)));
  else if (!S.filter) update(() => (S.filter = f));
}
export function filterOf(d: Doc): BoardFilter | null {
  if (d.type === 'filter' && d.filter) return { id: d.filter, name: FILTER_TEXT[d.filter].name };
  if (d.type === 'text' && d.q) return { id: 'text', name: `«${d.q}»`, q: d.q };
  return null;
}
export function unfilter(): void {
  const f = S.filter;
  if (!f) return;
  const pill = document.querySelector('.cx-fpill');
  const had = !!pill?.contains(document.activeElement);
  update(() => {
    S.filter = null;
    if (f.id === 'text') S.q = '';
  });
  if (had) document.getElementById('search')?.focus({ preventScroll: true });
}
/** Off the board, or with another text, the filter is gone. */
export function keepFilter(): void {
  const f = S.filter;
  if (!f) return;
  if (where() !== 'board' || (f.id === 'text' && S.q !== f.q))
    update(() => {
      S.filter = null;
      if (f.id === 'text' && S.q === f.q) S.q = '';
    });
}

/** What a row does. */
export function run(d: Doc): 'close' | 'make' | 'filter' {
  if (!['make', 'filter', 'text'].includes(d.type)) noteRecent(d.k);
  switch (d.type) {
    case 'task':
    case 'jira':
      return 'close';
    case 'make':
      return 'make';
    case 'filter':
    case 'text':
      return 'filter';
    default:
      return 'close';
  }
}
/** After the panel closed: open what was chosen. */
export function openDoc(d: Doc, from?: HTMLElement | null): void {
  switch (d.type) {
    case 'task':
    case 'jira':
      return void import('./detail.ts').then((x) => x.openCard(d.id!, { quick: true, source: from ?? null }));
    case 'vida':
      return openLife(d.id);
    case 'vproj':
      return openLife();
    case 'page':
      pick([d.project!], 'home');
      return void import('./ui/Project.tsx').then((x) => x.openPage(d.id!));
    case 'proj':
      return pick([d.id!], 'home');
    case 'remote':
      return platform.openExternal(d.remote!.url);
    default:
      return d.run?.();
  }
}

/** The tasks of Vida, for its peek. */
export const lifeOpen = (projectId: string): number => [...S.tasks.values()].filter((t) => t.project_id === projectId && opened(t)).length;
export const keysText = keysOf;
export const lifeList = lifeProjects;
