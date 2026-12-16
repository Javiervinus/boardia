import { ApiError, type JiraIssueView, type JiraItem, type JiraState, type JiraTarget } from '@task-board/core';
import { SPRING } from '@task-board/tokens';
import { flushSync } from 'react-dom';
import { openInJira } from './actions.ts';
import { external, taskOf } from './derive.ts';
import { jiraTasks } from './jira.ts';
import { laneColumns } from './lane.ts';
import { showOwnMenu, type Place } from './menu.ts';
import { flip, rectOf, reduced, travel } from './motion.ts';
import type { MenuItems } from './platform/index.ts';
import { openSettings } from './settings.ts';
import { S, update } from './store.ts';
import { s } from './strings/index.ts';
import { api, details, pull, reason, toast } from './sync.ts';

/**
 * Moving his own tasks of Jira from here, one at a time and only with the switch on. Nothing moves on the screen
 * before Jira answers; undo is one more move. The server holds every lock; the screen only says them.
 */

/** What Jira answered to a move, said under its state, with the one thing he can do about it. */
export interface Why {
  text: string;
  /** `key`: change the key. `set`: open the settings. `jira`: open the task in Jira. */
  act: 'key' | 'set' | 'jira' | null;
  strong: boolean;
}

let moving: ReadonlyMap<string, string> = new Map();
let why: ReadonlyMap<string, Why> = new Map();
const put = <T>(map: ReadonlyMap<string, T>, key: string, value: T | null) => {
  const next = new Map(map);
  if (value === null) next.delete(key);
  else next.set(key, value);
  return next;
};

/** The state it is going to, while Jira answers. */
export const movingTo = (key: string): string | undefined => moving.get(key);
export const whyOf = (key: string): Why | undefined => why.get(key);
/** One move at a time: while Jira answers one, the others wait. */
export const busy = (): boolean => moving.size > 0;
/** His, with the switch on. */
export const canMove = (item: Pick<JiraItem, 'mine'>): boolean => !!S.jira?.writes && item.mine;
/** His, and only the switch keeps it from moving. */
export const switchedOff = (item: Pick<JiraItem, 'mine'>): boolean => !!S.jira && !S.jira.writes && item.mine;

/**
 * Turns on the switch of the settings, from where he tried to move. Only his tap does it; the server lets only the app
 * turn it on. The screen takes it at once, and the live channel brings the rest.
 */
export async function turnOn(): Promise<boolean> {
  try {
    const next = await api().setJiraWrites(true);
    details.setQueryData(['jira'], next);
    update(() => S.jira && (S.jira = { ...S.jira, writes: next.writes, read_only: next.read_only }));
    return next.writes;
  } catch (error) {
    toast(reason(error));
    return false;
  }
}

/** An answer stays with the task it was about: closing it forgets it. */
export const forget = (): void => void (why.size && update(() => (why = new Map())));

const idOf = (key: string) => `jira-${key}`;
const issueOf = (key: string) => details.getQueryData<JiraIssueView>(['jira-issue', key]);

/**
 * Its place among the columns of its board: the column, then the state inside it. A state no task is in yet is found
 * by the name of its column. Unknown goes last.
 */
function order(jira: JiraState, item: JiraItem) {
  const sprint = item.sprint ?? '';
  const columns = jira.columns?.[sprint] ?? Object.values(jira.columns ?? {})[0] ?? [];
  const names = (jira.column_names?.[sprint] ?? Object.values(jira.column_names ?? {})[0] ?? []).map((x) => x.toLocaleLowerCase());
  return (status: string, name: string) => {
    const c = columns.findIndex((ids) => ids.includes(status));
    if (c >= 0) return c * 1000 + columns[c]!.indexOf(status);
    const n = names.indexOf(name.toLocaleLowerCase());
    return n < 0 ? Infinity : n * 1000 + 999;
  };
}

interface Choice {
  target: JiraTarget | null;
  status: string;
  name: string;
  category: JiraTarget['category'];
}

/**
 * «Mover a»: the states Jira offers now, in the order of the columns, with the current one marked. The ones
 * that close it without being the done of the board («Cancelado») go last, apart, and ask once more.
 */
export function choices(jira: JiraState, item: JiraItem, view: JiraIssueView): { main: Choice[]; end: Choice[] } {
  const at = order(jira, item);
  const seen = new Set([view.status.id]);
  const list: (Choice & { i: number })[] = [{ target: null, status: view.status.id, name: view.status.name || item.status, category: view.status.category, i: -1 }];
  view.targets.forEach((target, i) => {
    if (seen.has(target.status)) return;
    seen.add(target.status);
    list.push({ target, status: target.status, name: target.name, category: target.category, i });
  });
  list.sort((a, b) => at(a.status, a.name) - at(b.status, b.name) || a.i - b.i);
  const done = list.find((x) => x.category === 'done');
  const ends = (x: Choice) => x.category === 'done' && (x !== done || /cancel/i.test(x.name)) && !!x.target;
  return { main: list.filter((x) => !ends(x)), end: list.filter(ends) };
}

/** Opens «Mover a» for a task of his. Its states are the ones Jira gave when it was read; a subtask asks first. */
export async function moveMenu(item: JiraItem, at: Place, from?: HTMLElement): Promise<void> {
  const jira = S.jira;
  if (!jira || !canMove(item) || busy()) return;
  let view = issueOf(item.key);
  if (!view) {
    try {
      view = await api().jiraIssue(item.key);
      details.setQueryData(['jira-issue', item.key], view);
    } catch (error) {
      return tell(item.key, failure(error));
    }
  }
  const { main, end } = choices(jira, item, view);
  const entry = (x: Choice) =>
    !x.target
      ? { name: x.name, on: true }
      : x.target.in_jira
        ? { name: x.name, note: s.jira.lock, out: true, label: s.jira.asks(x.name), run: () => openInJira(idOf(item.key)) }
        : { name: x.name, run: () => void move(item, x.target!, view) };
  const items: MenuItems = main.map(entry);
  if (end.length) items.push(null, ...end.map((x) => (x.target!.in_jira ? entry(x) : { ...entry(x), sure: s.jira.sure })));
  showOwnMenu(at, items, { head: s.jira.moveTo, tag: 'j-mm', from });
}

/** What the server said, in the words of the table of moves. */
export function failure(error: unknown): Why {
  const code = error instanceof ApiError ? error.code : '';
  const act: Why['act'] =
    code === 'jira_read_only_key' ? 'key' : code === 'jira_writes_off' ? 'set' : ['jira_no_move', 'jira_in_jira', 'jira_unsure'].includes(code) ? 'jira' : null;
  return { text: code === 'jira_down' ? s.jira.notMoved : reason(error), act, strong: code === 'jira_read_only_key' };
}

export const actText = (act: Why['act']): string => (act === 'key' ? s.jira.changeKey : act === 'set' ? s.jira.openSettings : s.jira.open);
export function act(key: string, what: Why['act']): void {
  if (what === 'jira') openInJira(idOf(key));
  else if (what) openSettings('links');
}

/** Is he looking at it? Then the answer goes under its state; if not, it comes as a notice. */
const looked = (key: string) => {
  const open = S.open && taskOf(S.open);
  return !!open && (open.key === key || (S.jira?.items.find((x) => x.key === key)?.parent_key ?? null) === open.key);
};
function tell(key: string, w: Why): void {
  update(() => (why = put(why, key, w)));
  if (!looked(key)) toast(w.text, w.act ? actText(w.act) : undefined, w.act ? () => act(key, w.act) : undefined);
}

/** The state of Jira with the task in its new place. */
function placed(key: string, status: { id: string; name: string; category: JiraItem['category'] }, since?: string): { jira: JiraState; moved: JiraItem; next: JiraState } | null {
  const jira = S.jira;
  const item = jira?.items.find((x) => x.key === key);
  if (!jira || !item) return null;
  const columns = jira.columns?.[item.sprint ?? ''];
  const found = columns ? columns.findIndex((ids) => ids.includes(status.id)) : -1;
  const column = columns ? (found < 0 ? null : found) : item.column;
  const now = new Date().toISOString();
  const moved: JiraItem = { ...item, status: status.name, status_id: status.id, category: status.category, column, since: since ?? (column === item.column ? item.since : now), updated_at: now };
  return { jira, moved, next: { ...jira, items: jira.items.map((x) => (x === item ? moved : x)) } };
}

const EDGE = 24;
const SCROLL_WAIT = 450;
/** The strip slides just enough to show the column where the card goes, so he sees it arrive. */
async function reveal(key: string, column: number): Promise<void> {
  const card = document.querySelector<HTMLElement>(`#board .lane .card[data-id="${idOf(key)}"]`);
  const box = card?.closest<HTMLElement>('.l-scroll');
  const head = box?.querySelectorAll<HTMLElement>('.l-hd')[column];
  if (!box || !head || !box.offsetParent) return;
  const r = head.getBoundingClientRect();
  const b = box.getBoundingClientRect();
  const dx = r.right > b.right - EDGE ? r.right - b.right + EDGE : r.left < b.left + EDGE ? r.left - b.left - EDGE : 0;
  const left = Math.max(0, Math.min(box.scrollWidth - box.clientWidth, box.scrollLeft + dx));
  if (Math.abs(left - box.scrollLeft) < 1) return;
  if (reduced()) {
    box.scrollLeft = left;
    return;
  }
  await new Promise<void>((done) => {
    const end = () => {
      box.removeEventListener('scrollend', end);
      clearTimeout(late);
      done();
    };
    const late = setTimeout(end, SCROLL_WAIT);
    box.addEventListener('scrollend', end);
    box.scrollTo({ left, behavior: 'smooth' });
  });
}

/**
 * The task goes to its new column only once Jira said yes: the card travels there and the others make room.
 * `since` is kept when it stays in its column, and given back on an undo.
 */
async function place(key: string, status: { id: string; name: string; category: JiraItem['category'] }, since?: string): Promise<void> {
  const ahead = placed(key, status, since);
  if (ahead) await reveal(key, laneColumns(ahead.next).at(ahead.moved));
  const now = placed(key, status, since);
  if (!now) return;
  const { jira, next } = now;
  const change = () =>
    flushSync(() =>
      update(() => {
        moving = put(moving, key, null);
        S.jira = next;
        S.tasks = new Map([...[...S.tasks.values()].filter((t) => !external(t) || t.project_id !== jira.project_id), ...jiraTasks(next, S.statuses)].map((t) => [t.id, t]));
      }),
    );
  const card = () => document.querySelector<HTMLElement>(`#board .lane .card[data-id="${idOf(key)}"]`);
  const el = card();
  const from = el?.offsetParent ? { rect: rectOf(el), node: el.cloneNode(true) as HTMLElement } : null;
  flip([...document.querySelectorAll<HTMLElement>('#board .lane .card, #board .l-sw')].filter((x) => x !== el), change, { spring: SPRING.quick });
  const to = card();
  if (from && to && to !== el && to.offsetParent) travel(idOf(key), { from, toEl: to, spring: SPRING.quick });
}

/** One move, sent once. A failure is said, never tried again by itself. */
export async function move(item: JiraItem, target: JiraTarget, view: JiraIssueView, undo?: { since: string }): Promise<void> {
  const key = item.key;
  const from = { id: view.status.id, name: view.status.name || item.status, category: view.status.category };
  update(() => {
    moving = put(moving, key, target.name);
    why = put(why, key, null);
  });
  try {
    const { issue } = await api().moveJira(key, { transition: target.transition, from: from.id, to: target.status, ...(undo && { undo: true }) });
    if (issue) details.setQueryData(['jira-issue', key], issue);
    const before = S.jira?.items.find((x) => x.key === key)?.since;
    // It waits as it is while the strip shows where it goes, and stops waiting as it moves.
    await place(key, issue?.status ?? { id: target.status, name: target.name, category: target.category }, undo?.since);
    update(() => (moving = put(moving, key, null)));
    if (undo) toast(s.jira.back(target.name));
    else toast(s.jira.moved(target.name), s.app.undo, () => void back(key, from, issue, before ?? item.since));
  } catch (error) {
    update(() => (moving = put(moving, key, null)));
    // Someone moved it in Jira: it goes where it is now, and says so.
    const status = error instanceof ApiError && error.code === 'jira_moved' ? (error.details as { status?: { id: string; name: string; category: JiraItem['category'] } } | null)?.status : undefined;
    if (status) await place(key, status);
    tell(key, failure(error));
  } finally {
    void pull();
  }
}

/** Undo is one more move, back to where it was. When Jira offers no way back from here, it says so. */
async function back(key: string, to: { id: string; name: string }, after: JiraIssueView | null, since: string): Promise<void> {
  const item = S.jira?.items.find((x) => x.key === key);
  if (!item || busy()) return;
  let view = after;
  if (!view) {
    try {
      view = await api().jiraIssue(key);
    } catch (error) {
      return tell(key, failure(error));
    }
  }
  const target = view.targets.find((x) => x.status === to.id && !x.in_jira);
  if (!target) return tell(key, { text: s.jira.noBack, act: 'jira', strong: false });
  await move(item, target, view, { since });
}
