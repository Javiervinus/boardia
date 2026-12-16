import { addDays, dayOf, dueGroup, LIMITS, parseDue, remindersBetween, whenText, type DueGroup, type Task } from '@task-board/core';
import { flushSync } from 'react-dom';
import { addTask, archive, block, closing, moveCard, setDue, unblock } from './actions.ts';
import { external, hit, lifeProjects, taskOf, where } from './derive.ts';
import { closePopup, lastInputWasKeyboard, showMenu, type Place } from './menu.ts';
import { reduced } from './motion.ts';
import { platform } from './platform/index.ts';
import { alone, S, saveLife, update } from './store.ts';
import { s } from './strings/index.ts';
import { denied, markSeen, skip, toast } from './sync.ts';

// «Vida»: his tasks outside work. Always a list by date, never a board, and the only thing of the board that hides
// in one tap, because it is the only thing that is not shared in a call.

/** The curve and the time of round 9. */
export const CURVE = 'cubic-bezier(.2,.8,.2,1)';
export const FOLD = 200;
/** Rows of Vida in «Cómo va»: in the middle of the list the block stays short. */
export const BLOCK_ROWS = 6;
/** Done tasks stay in «Hecho» for a month. */
const DONE_DAYS = 30;

export const today = (): string => dayOf();
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const byDue = (a: Task, b: Task) => (a.due_date ?? '9999').localeCompare(b.due_date ?? '9999') || a.key.localeCompare(b.key, 'en', { numeric: true });

/** The project for loose tasks («Día a día»): the first one of Vida. */
export const homeProject = () => lifeProjects()[0];
/** Vida is there: the board is open and it has a running project. */
export const hasLife = (): boolean => where() !== 'blank' && lifeProjects().length > 0;
export const isLife = (projectId: string): boolean => lifeProjects().some((p) => p.project.id === projectId);
/** Hidden on this computer: it shows nowhere, not in search and not in a reminder. */
export const unseenHere = (projectId: string | undefined): boolean => S.life.hide && !!projectId && isLife(projectId);
/** Written by an agent, not by him: it says who. */
export const byAgent = (t: Task): boolean => t.created_by.kind !== 'person';

const cache = new WeakMap<ReadonlyMap<string, Task>, { projects: unknown; list: Task[] }>();
/** Its tasks: by themselves, not from Jira and not canceled. */
export function lifeTasks(): Task[] {
  const projects = lifeProjects();
  const kept = cache.get(S.tasks);
  if (kept && kept.projects === projects) return kept.list;
  const ids = new Set(projects.map((p) => p.project.id));
  const list = [...S.tasks.values()].filter((t) => ids.has(t.project_id) && !t.parent && !external(t) && t.category !== 'canceled');
  cache.set(S.tasks, { projects, list });
  return list;
}
const open = (t: Task) => t.category !== 'done';

export const groupOf = (t: Task, day = today()): DueGroup => dueGroup(t, day) ?? 'none';
/** What is still to do, by date, as the search leaves it. */
export const openTasks = (): Task[] => lifeTasks().filter((t) => open(t) && hit(t)).sort(byDue);
export const doneTasks = (): Task[] => {
  const from = addDays(today(), -DONE_DAYS);
  return lifeTasks()
    .filter((t) => !open(t) && hit(t) && dayOf(new Date(t.closed_at ?? t.updated_at)) >= from)
    .sort((a, b) => (b.closed_at ?? b.updated_at).localeCompare(a.closed_at ?? a.updated_at));
};
const NEAR: DueGroup[] = ['late', 'today', 'week'];
/** Late, today and the rest of this week. */
export const near = (): Task[] => {
  const day = today();
  return openTasks().filter((t) => NEAR.includes(groupOf(t, day)));
};
export const blockRows = (): Task[] => near().slice(0, BLOCK_ROWS);
/** Late or for today, whatever the search says. */
export const urgent = (): number => {
  const day = today();
  return lifeTasks().filter((t) => open(t) && (groupOf(t, day) === 'late' || groupOf(t, day) === 'today')).length;
};
export const GROUPS: Exclude<DueGroup, 'done'>[] = ['late', 'today', 'week', 'later', 'none'];
export const groups = (): { group: Exclude<DueGroup, 'done'>; tasks: Task[] }[] => {
  const day = today();
  const list = openTasks();
  return GROUPS.map((group) => ({ group, tasks: list.filter((t) => groupOf(t, day) === group) })).filter((x) => x.tasks.length);
};

/** The line over the list when nothing presses: all done today, nothing this week, or nothing at all. */
export function stateLine(home: boolean): { bold: string; text: string } | null {
  const left = lifeTasks().filter(open);
  if (!left.length) return { bold: '', text: s.life.nothing };
  if (S.q.trim()) return null;
  const day = today();
  const doneToday = lifeTasks().some((t) => !open(t) && !!t.closed_at && dayOf(new Date(t.closed_at)) === day);
  const next = left.filter((t) => t.due_date).sort(byDue)[0];
  const quiet = home && !near().length;
  const after = next && quiet ? s.life.next(next.title, whenText(next.due_date!, day)) : '';
  if (!urgent() && doneToday) return { bold: s.life.allDone, text: after };
  return quiet ? { bold: '', text: s.life.quiet + after } : null;
}

export const hideKey = (): string => s.life.hideKey(platform.os === 'mac');

/** What the menu bar of the Mac says. */
export function syncLifeBar(): void {
  if (!platform.lifeBar) return;
  const state = { text: S.life.hide ? s.life.show : s.life.hide, enabled: S.mode === 'ready' && !!S.projects.length && lifeProjects().length > 0 };
  const key = JSON.stringify(state);
  if (key === barSaid) return;
  barSaid = key;
  platform.lifeBar(state);
}
let barSaid = '';

// Moving around.

const lifeEl = () => document.getElementById('life');
const sectionEl = () => document.querySelector<HTMLElement>('#side .v-sec');

/** The whole list. It goes back to where he was: it does not touch what was chosen. */
export function openLife(id?: string): void {
  if (S.life.hide || !hasLife()) return;
  closing.now();
  skip();
  closePopup();
  flushSync(() =>
    update(() => {
      S.life.page = true;
      S.life.asking = null;
      S.sel = [];
    }),
  );
  const page = lifeEl();
  page?.scrollTo(0, 0);
  if (lastInputWasKeyboard()) page?.querySelector<HTMLElement>('h1')?.focus({ preventScroll: true });
  if (id) {
    page?.querySelector(`.v-row[data-vid="${id}"]`)?.scrollIntoView({ block: 'nearest' });
    arrive(id, page ?? document);
  }
  // What an agent wrote stays marked a moment, then it counts as seen.
  setTimeout(() => {
    if (where() !== 'life') return;
    for (const t of lifeTasks()) if (S.marks.has(t.id)) markSeen(t.id);
  }, 1600);
}
export function closeLife(): void {
  if (!S.life.page) return;
  update(() => {
    S.life.page = false;
    S.life.asking = null;
  });
}

/** The capture field of the page, for «Nueva tarea» while the list is open. */
export function focusCapture(): boolean {
  const input = where() === 'life' ? lifeEl()?.querySelector<HTMLInputElement>('.v-in') : null;
  input?.focus();
  return !!input;
}

let toggled = 0;
/** One line, «Vida oculta», with no count and no titles. Each computer remembers it, and only when he changes it. */
export function setHide(to: boolean, byKey = false): void {
  // The menu of the Mac and the key may both say it.
  if (S.life.hide === to || performance.now() - toggled < 250) return;
  if (S.mode !== 'ready' || !S.projects.length || !lifeProjects().length) return;
  toggled = performance.now();
  const el = sectionEl();
  const home = where() === 'home' && !!el?.offsetParent;
  const h0 = home ? el!.offsetHeight : 0;
  const had = !!(el?.contains(document.activeElement) || lifeEl()?.contains(document.activeElement));
  closePopup();
  flushSync(() =>
    update(() => {
      S.life.hide = to;
      S.life.asking = null;
      if (!to) return;
      S.life.page = false;
      // Nothing of Vida stays on the screen, not even chosen on the board.
      if (S.pick.some(isLife)) S.pick = S.pick.filter((id) => !isLife(id));
    }),
  );
  saveLife({ hide: S.life.hide, warned: S.life.warned });
  syncLifeBar();
  const now = sectionEl();
  if (home && now && !reduced()) {
    now.animate([{ height: `${h0}px`, overflow: 'clip' }, { height: `${now.offsetHeight}px`, overflow: 'clip' }], { duration: FOLD, easing: CURVE });
    if (to) now.querySelector('.v-off')?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, delay: 40, easing: 'ease-out', fill: 'backwards' });
  }
  // By key, the focus moves only when it was in Vida or is left nowhere: writing in a card keeps its place.
  const loose = !document.activeElement || document.activeElement === document.body;
  if (had || (byKey && loose)) now?.querySelector<HTMLElement>(to ? '[data-life="show"]' : '[data-life="hide"]')?.focus({ preventScroll: true });
}

/** A row that arrives opens its place; one that an agent wrote keeps a soft mark a moment longer. */
export function arrive(id: string, scope: ParentNode = document): void {
  if (reduced()) return;
  requestAnimationFrame(() => {
    for (const row of scope.querySelectorAll<HTMLElement>(`.v-row[data-vid="${id}"]`)) {
      if (!row.offsetParent) continue;
      const h = row.offsetHeight;
      row.animate([{ height: '0px', opacity: 0, overflow: 'clip', paddingTop: 0, paddingBottom: 0 }, { height: `${h}px`, opacity: 1, overflow: 'clip' }], { duration: FOLD, easing: CURVE });
      const t = taskOf(id);
      if (t && byAgent(t)) row.animate([{ background: 'var(--hover)' }, { background: 'var(--hover)', offset: 0.6 }, { background: 'transparent' }], { duration: 1600, easing: 'ease-out' });
    }
  });
}

// Changes. Each one is undone with ⌘Z, like the rest of the board.

/** Rows on their way to «Hecho»: the circle is already full and the title struck through. */
export const going = new Set<string>();
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Done: the circle fills, the title is struck through, a breath, the row closes, and «Deshacer» comes in the toast. */
export async function tick(id: string, button?: HTMLElement | null): Promise<void> {
  const t = taskOf(id);
  if (!t || going.has(id) || denied()) return;
  if (S.life.asking) update(() => (S.life.asking = null));
  if (!open(t)) {
    moveCard(id, 'todo', { quick: true, fly: false, said: null });
    return;
  }
  const rows = [...document.querySelectorAll<HTMLElement>(`.v-row[data-vid="${id}"]`)].filter((r) => r.offsetParent);
  const focused = !!button && document.activeElement === button;
  const scope = button?.closest<HTMLElement>('.v-body, .v-groups');
  const at = scope ? [...scope.querySelectorAll('.v-tick')].indexOf(button!) : -1;
  const folds: Animation[] = [];
  if (!reduced() && rows.length) {
    flushSync(() => update(() => going.add(id)));
    for (const row of rows) row.querySelector('.v-tick')?.animate([{ transform: 'scale(.8)' }, { transform: 'none' }], { duration: 160, easing: CURVE });
    await wait(340);
    for (const row of rows) folds.push(row.animate([{ height: `${row.offsetHeight}px`, opacity: 1, overflow: 'clip' }, { height: '0px', opacity: 0, overflow: 'clip', paddingTop: 0, paddingBottom: 0 }], { duration: FOLD, easing: CURVE, fill: 'forwards' }));
    await Promise.all(folds.map((x) => x.finished.catch(() => undefined)));
  }
  going.delete(id);
  const now = taskOf(id);
  if (now && open(now)) moveCard(id, 'done', { quick: true, fly: false, said: s.life.ticked(t.title) });
  else update(() => undefined);
  for (const x of folds) x.cancel();
  if (!focused || !scope?.isConnected) return;
  const ticks = scope.querySelectorAll<HTMLElement>('.v-tick');
  (ticks[Math.max(0, at)] ?? ticks[ticks.length - 1] ?? scope.closest('.v-sec, #life')?.querySelector<HTMLElement>('.v-in'))?.focus({ preventScroll: true });
}

/** One line, what and when. The date in words leaves the title; an hour stays and only suggests the calendar. */
export async function addLife(text: string, skipPhrase: string | null, from: 'home' | 'page'): Promise<boolean> {
  const project = homeProject();
  if (!text.trim() || !project || denied()) return false;
  const day = today();
  const read = parseDue(text, day, skipPhrase ?? undefined);
  const title = capital(read.title.replace(/\s+/g, ' ').trim()).slice(0, LIMITS.title);
  const task = await addTask({ project: project.project.id, title, due_date: read.due_date, first: true });
  if (!task) return false;
  if (!S.life.warned) {
    update(() => (S.life.warned = true));
    saveLife({ hide: S.life.hide, warned: true });
  }
  const seen = where() === 'home' && blockRows().some((x) => x.id === task.id);
  if (from === 'home' && !seen) toast(task.due_date ? s.life.saved(whenText(task.due_date, day)) : s.life.savedNone, s.life.see, () => openLife(task.id));
  return true;
}

const redate = (id: string, due: string | null) => {
  setDue(id, due);
  arrive(id);
};
const restate = (id: string, to: 'todo' | 'doing') => {
  moveCard(id, to, { quick: true, fly: false, said: null });
  arrive(id);
};
export const askWhy = (id: string): void => update(() => (S.life.asking = id));
export function saveWhy(id: string, text: string): void {
  const reason = capital(text.trim());
  update(() => (S.life.asking = null));
  if (!reason || denied()) return;
  block(id, { reason: reason.slice(0, 60) });
  arrive(id);
}

/** «…» and the right click of a row. */
export function lifeMenu(id: string, at: Place, end = false): void {
  const t = taskOf(id);
  if (!t || denied()) return;
  const done = !open(t);
  const day = today();
  const m = s.life.menu;
  showMenu(
    at,
    [
      { name: m.today, disabled: done || t.due_date === day, run: () => redate(id, day) },
      { name: m.tomorrow, disabled: done || t.due_date === addDays(day, 1), run: () => redate(id, addDays(day, 1)) },
      { name: m.none, disabled: done || !t.due_date, run: () => redate(id, null) },
      null,
      t.block ? { name: m.unwait, run: () => unblock(id) } : { name: m.wait, disabled: done, run: () => askWhy(id) },
      { name: t.category === 'doing' ? m.todo : m.doing, disabled: done, run: () => restate(id, t.category === 'doing' ? 'todo' : 'doing') },
      null,
      { name: m.cut, run: () => archive(id, s.life.cut) },
    ],
    end,
  );
}

// Reminders: the eve of the day and its morning, without choosing anything. Hidden on this computer, none shows here.

const CHECKED = 'task-board.life-checked';
const REMINDED = 'task-board.life-reminded';
/** A computer that was off does not bring back a whole week of them. */
const BACK = 12 * 3_600_000;

function readReminded(): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(REMINDED) ?? '[]');
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function show(title: string, body: string): void {
  if (platform.notify) return platform.notify(title, body);
  // The browser never asks: only where he already allowed it.
  if (typeof Notification !== 'undefined' && Notification.permission === 'granted') new Notification(title, { body });
}

export function remind(now = new Date()): void {
  if (alone || S.mode !== 'ready' || !S.projects.length) return;
  const last = Number(localStorage.getItem(CHECKED)) || now.getTime();
  localStorage.setItem(CHECKED, String(now.getTime()));
  if (S.life.hide) return;
  const list = remindersBetween(lifeTasks(), { since: new Date(Math.max(last, now.getTime() - BACK)), until: now });
  if (!list.length) return;
  const said = readReminded();
  for (const { task, kind } of list) {
    const key = `${task.id}:${kind}:${task.due_date}`;
    if (said.includes(key)) continue;
    said.push(key);
    show(kind === 'eve' ? s.life.remindEve : s.life.remindMorning, task.title);
  }
  localStorage.setItem(REMINDED, JSON.stringify(said.slice(-200)));
}

let timer = 0;
export function startReminders(): void {
  if (alone || timer) return;
  timer = window.setInterval(() => remind(), 60_000);
}
