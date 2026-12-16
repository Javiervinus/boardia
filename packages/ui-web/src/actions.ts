import { isOpen, LIMITS, newId, positionBetween, resumeText, type Input, type ProjectIcon, type ProjectOverview, type StatusCategory, type Task } from '@task-board/core';
import { EASE, MS } from '@task-board/tokens';
import { landChip, showChip } from './chip.ts';
import { cardEl, commit, rowEl, visible, type Mover } from './commit.ts';
import { blocked, external, isMine, inColumn, inInbox, inboxOf, kidsOf, nameOf, onInbox, statusOf, taskOf, viewOf, where, whyOf } from './derive.ts';
import { turnOn } from './jiraMove.ts';
import { lastInputWasKeyboard, type Place } from './menu.ts';
import { reduced, rectOf, travel, type Rect } from './motion.ts';
import { platform } from './platform/index.ts';
import { catchUp, command, details, failed, hideToast, markProject, pull, replay, say, send, skip, toast, type Command } from './sync.ts';
import { putTask, S, savePrefs, update } from './store.ts';
import { s } from './strings/index.ts';

// His own changes can be undone: each one leaves here the commands that take it back.

const undos: Command[][] = [];
export const keep = (...commands: Command[]) => {
  undos.push(commands);
  if (undos.length > 30) undos.shift();
};
export const canUndo = (): boolean => undos.length > 0;
export async function undo(): Promise<void> {
  const commands = undos.pop();
  if (!commands) return;
  hideToast();
  try {
    await replay(commands);
    await pull();
    void details.invalidateQueries();
  } catch (error) {
    failed(error);
  }
}

/** Shows the change at once and then tells the server. */
async function write(job: Promise<Task>): Promise<Task | null> {
  try {
    const task = await job;
    update(() => putTask(task));
    void details.invalidateQueries({ queryKey: ['task', task.id] });
    return task;
  } catch (error) {
    undos.pop();
    failed(error);
    return null;
  }
}
const touch = (task: Task, patch: Partial<Task>): Task => ({ ...task, updated_at: new Date().toISOString(), ...patch });

/** Between two neighbours of the same column. Without any, on top. */
export interface Spot {
  before?: string | undefined;
  after?: string | undefined;
}

function position(status: string, spot: Spot, id: string): string {
  const list = inColumn(status).filter((t) => t.id !== id);
  const at = spot.before ? list.findIndex((t) => t.id === spot.before) : spot.after ? list.findIndex((t) => t.id === spot.after) + 1 : 0;
  try {
    return positionBetween(list[at - 1]?.position ?? null, list[at]?.position ?? null);
  } catch {
    return list[at]?.position ?? 'a0';
  }
}

/** Where a card is now, to put it back there. */
function spotOf(task: Task, group: Task[] = []): Spot {
  const list = inColumn(task.status_id).filter((t) => t === task || !group.includes(t));
  const at = list.findIndex((t) => t.id === task.id);
  return list[at + 1] ? { before: list[at + 1]!.id } : list[at - 1] ? { after: list[at - 1]!.id } : {};
}

/** Finishing a task takes away the blocks it was causing. It does not move those tasks. */
function place(task: Task, to: StatusCategory, spot: Spot): void {
  const status = statusOf(to)!;
  const now = new Date().toISOString();
  const end = !isOpen(to);
  const same = task.category === to;
  const next = touch(task, { status_id: status.id, status: status.name, category: to, position: position(status.id, spot, task.id) });
  if (!same) Object.assign(next, { unblocked: null, closed_at: end ? now : null, closed_by: end ? S.me : null });
  putTask(next);
  if (to === 'done' && !same) for (const x of S.tasks.values()) if (x.block?.by?.id === task.id) putTask({ ...x, block: null, unblocked: { at: now, by_key: task.key } });
}

export interface MoveOptions extends Spot {
  quick?: boolean;
  from?: Mover['from'];
  /** The hand already took care of the trip. */
  fly?: boolean;
  /** What the toast says instead of where it went; null says nothing. */
  said?: string | null;
}

export const openInJira = (id: string): void => {
  const url = taskOf(id)?.external_url;
  if (url) platform.openExternal(url);
};
/** What lives in Jira does not move by dragging: his own move from the task, with the switch on; the rest in Jira. */
export const jiraHint = (id: string): void => {
  const t = taskOf(id);
  if (S.jira?.writes && t && isMine(t)) toast(s.jira.inTask, s.jira.openTask, () => opening.card(id));
  // His, with the switch off: he may not know it is there. One tap turns it on, and then he moves it from the task.
  else if (S.jira && t && isMine(t)) toast(s.jira.switchOff, s.jira.turnOn, () => void turnOn().then((on) => on && toast(s.jira.nowOn, s.jira.openTask, () => opening.card(id))));
  else toast(s.jira.moveThere, s.jira.open, () => openInJira(id));
};

/** Asks about subtasks still open, next to the card. `answer` is null when nothing was chosen. */
export const ask: { open: (id: string, left: Task[], answer: (how: 'done' | 'cancel' | null) => void) => void } = { open: () => {} };

export function moveCard(id: string, to: StatusCategory, { quick, fly = true, from, said, ...spot }: MoveOptions = {}): void {
  const task = taskOf(id);
  if (!task || external(task)) return;
  const same = task.category === to;
  if (same && !spot.before && !spot.after) return;
  if (S.play) {
    S.play.over.delete(id);
    S.play.left = S.play.left.filter((e) => e.task !== id);
  }
  const open = !same && !isOpen(to) ? kidsOf(id).filter((x) => isOpen(x.category)) : [];
  const group = [task, ...open];
  const back = group.map((x) => command('moveTask', x.id, { status: x.status_id, ...spotOf(x, group) }));
  const freed = to === 'done' && !same ? [...S.tasks.values()].filter((x) => x.block?.by?.id === id) : [];
  commit(() => place(task, to, spot), { movers: fly ? [{ id, ...(from && { from }) }] : [], quick: quick ?? false });
  const state = statusOf(to)!.name;
  const go = (how?: 'done' | 'cancel') => {
    keep(...back, ...freed.map((x) => command('blockTask', x.id, { by: id, ...(x.block?.reason && { reason: x.block.reason }) })));
    if (how) commit(() => open.forEach((x) => place(x, how === 'done' ? 'done' : 'canceled', {})));
    void write(send('moveTask', id, { status: to, ...spot, ...(how && { open_subtasks: how }) })).then((done) => done && (how || freed.length) && void pull());
    if (same || said === null) return;
    const name = task.title;
    if (said !== undefined && !how) return toast(said, s.app.undo, () => void undo());
    toast(how ? s.toast.closed(name, to === 'canceled' ? null : state, open.length, how === 'done') : `${to === 'canceled' ? s.toast.canceled(name) : s.toast.moved(name, state)}${freed[0] ? s.toast.freed(freed[0].title) : ''}`, s.app.undo, () => void undo());
  };
  if (!open.length) return go();
  ask.open(id, open, (how) => {
    if (how) return go(how);
    commit(() => putTask(task, ...freed), { movers: [{ id }] });
  });
}

/** From a menu. With the keyboard the card is just there, and it keeps the focus. */
export function pickState(id: string, to: StatusCategory): void {
  const key = lastInputWasKeyboard();
  moveCard(id, to, { quick: key });
  if (key && !S.open) cardEl(id)?.focus();
}

export function patch(id: string, body: Input<'patchTask'>, local: Partial<Task>, undoBody?: Input<'patchTask'>): void {
  const task = taskOf(id);
  if (!task) return;
  if (undoBody) keep(command('patchTask', id, undoBody));
  commit(() => putTask(touch(task, local)));
  void write(send('patchTask', id, body));
}

export function setLaunch(id: string, on: boolean): void {
  const task = taskOf(id)!;
  patch(id, { for_launch: on }, { for_launch: on }, { for_launch: !on });
  toast(on ? s.toast.launch(task.key, nameOf(task.project_id)) : s.toast.noLaunch(task.key), s.app.undo, () => void undo());
}

export const setDue = (id: string, due: string | null): void => patch(id, { due_date: due }, { due_date: due }, { due_date: taskOf(id)!.due_date });

export function setLabels(id: string, names: string[]): void {
  patch(id, { labels: names }, { labels: names.flatMap((n) => S.labels.find((l) => l.name === n) ?? []) }, { labels: taskOf(id)!.labels.map((l) => l.name) });
}

/** The card follows every letter; the server hears once, at the end. */
export const typeTitle = (id: string, title: string): void => update(() => putTask({ ...taskOf(id)!, title }));
export function saveTitle(id: string, before: string): void {
  const title = taskOf(id)?.title.trim().replace(/\s+/g, ' ');
  if (title === undefined || title === before) return;
  if (!title) return typeTitle(id, before);
  patch(id, { title }, { title }, { title: before });
}

const trim = (text: string) => text.trim().replace(/\s+/g, ' ').slice(0, LIMITS.note);
export function setNote(id: string, text: string): void {
  const task = taskOf(id)!;
  const next = trim(text);
  if (next === (task.note?.text ?? '')) return;
  keep(command('noteTask', id, task.note?.text ?? null));
  commit(() => putTask(touch(task, { note: next ? { text: next, at: new Date().toISOString(), author: S.me! } : null })));
  void write(send('noteTask', id, next || null)).then(() => void pull());
}

export function block(id: string, how: { reason?: string; by?: Task }): void {
  const task = taskOf(id)!;
  const by = how.by;
  keep(command('unblockTask', id));
  commit(() => putTask(touch(task, { unblocked: null, block: { since: new Date().toISOString(), reason: how.reason ?? null, author: S.me!, by: by ? { id: by.id, key: by.key, title: by.title, state: 'open' } : null, by_hidden: false } })));
  void write(send('blockTask', id, by ? { by: by.id } : { reason: how.reason! }));
}

export function unblock(id: string): void {
  const task = taskOf(id)!;
  const { by, reason } = task.block!;
  if (by || reason) keep(command('blockTask', id, { ...(reason && { reason }), ...(by && { by: by.id }) }));
  commit(() => putTask(touch(task, { block: null })));
  void write(send('unblockTask', id));
  toast(s.toast.unblocked(task.title), s.app.undo, () => void undo());
}

/** `said`: what the toast says instead of «se archivó». */
export function archive(id: string, said?: (title: string) => string): void {
  const task = taskOf(id)!;
  keep(command('restoreTask', id));
  const now = new Date().toISOString();
  if (S.open === id) closing.now();
  commit(() => putTask(...[task, ...kidsOf(id)].map((t) => ({ ...t, archived_at: now }))));
  void write(send('archiveTask', id)).then(() => void pull());
  toast((said ?? s.toast.archived)(task.title), s.app.undo, () => void undo());
}
/** Filled by the panel, which closes with its own movement. */
export const closing = { now: (): void => {} };

export function toTask(id: string): void {
  const task = taskOf(id)!;
  const parent = task.parent!;
  keep(command('convertTask', id, { parent: parent.id }));
  commit(() => putTask(touch(task, { parent: null, sub_position: null })));
  void write(send('convertTask', id, { parent: null }));
  toast(s.toast.isTask(task.key, parent.key), s.app.undo, () => void undo());
}

export function orderSub(id: string, spot: { before: string } | { after: string }, list: string[]): void {
  const kids = kidsOf(taskOf(id)!.parent!.id);
  const at = kids.findIndex((t) => t.id === id);
  keep(command('orderSubtask', id, kids[at + 1] ? { before: kids[at + 1]!.id } : { after: kids[at - 1]!.id }));
  const i = list.indexOf(id);
  const pos = (x: string | undefined) => (x ? (taskOf(x)?.sub_position ?? null) : null);
  update(() => putTask({ ...taskOf(id)!, sub_position: positionBetween(pos(list[i - 1]), pos(list[i + 1])) }));
  void write(send('orderSubtask', id, spot));
}

/** New tasks wait for the server: it gives them their key. */
export async function addTask(input: Omit<Input<'createTask'>, 'id'>, from?: (el: HTMLElement) => Mover['from']): Promise<Task | null> {
  try {
    const task = await send('createTask', { ...input, id: newId() });
    keep(command('archiveTask', task.id));
    commit(() => putTask(task));
    const el = cardEl(task.id);
    const start = visible(el) && from?.(el);
    if (start) travel(task.id, { from: start, toEl: el!, fadeIn: true, grab: true });
    return task;
  } catch (error) {
    failed(error);
    return null;
  }
}

export async function addSubtasks(parent: string, titles: string[]): Promise<void> {
  for (const title of titles) if (!(await addTask({ parent, title: title.slice(0, LIMITS.title) }))) return;
}

/** `quiet`: where it went can already be seen. */
export async function addTo(project: ProjectOverview['project'], title: string, box?: DOMRect, quiet?: (task: Task) => boolean): Promise<void> {
  if (project.is_inbox) return addToInbox(project, title, box);
  const task = await addTask({ project: project.id, title, first: true }, box && ((el) => ({ rect: { x: box.left + 10, y: box.top + 10, w: box.width - 20, h: 60 }, node: el.cloneNode(true) as HTMLElement })));
  if (task && !quiet?.(task)) toast(s.toast.added(task.status, project.name), s.app.open, () => opening.card(task.id));
}
export const opening = { card: (_id: string): void => {} };

/** It lands in «Por ordenar»: the title flies to its row and the count goes up. With the list on the screen, it shows up on top. */
async function addToInbox(project: ProjectOverview['project'], title: string, box?: DOMRect): Promise<void> {
  const showing = onInbox();
  const row = rowEl(project.id);
  const fly = !!box && !showing && !reduced() && visible(row);
  if (fly) showChip(title, null, box.left - 10, box.top - 14);
  const task = await addTask({ project: project.id, title, first: true });
  if (!task) return landChip(null);
  toast(s.sort.saved(project.name), s.sort.see, () => seeNew(task.id));
  if (showing) return fresh(task.id);
  if (!fly) return bump(project.id);
  landChip(rowEl(project.id), MS.long);
  setTimeout(() => bump(project.id), MS.mid);
}

/** The logo and the count of a row grow a moment: something arrived. */
export function bump(id: string): void {
  const row = rowEl(id);
  if (!row || reduced()) return;
  for (const el of row.querySelectorAll('.logo, .r-n')) el.animate([{ transform: 'scale(1.22)' }, { transform: 'none' }], { duration: MS.long, easing: EASE.out });
}

/** «Ver»: «Por ordenar», with the new one on top, marked a moment. The focus goes to its row, without a ring. */
export function seeNew(id: string): void {
  const t = taskOf(id);
  if (!t) return;
  if (!inInbox(t)) {
    pick([t.project_id], 'home');
    return opening.card(id);
  }
  if (onInbox() && S.pick[0] === t.project_id) closing.now();
  else pick([inboxOf()?.project.id ?? t.project_id], 'home');
  fresh(id);
}

export function fresh(id: string): void {
  requestAnimationFrame(() => {
    const el = document.querySelector<HTMLElement>(`#project .so[data-id="${id}"]`);
    if (!el) return;
    el.scrollIntoView({ block: 'nearest' });
    el.focus({ preventScroll: true, focusVisible: false } as FocusOptions);
    if (reduced()) return;
    el.classList.remove('fresh');
    void el.offsetWidth;
    el.classList.add('fresh');
    el.addEventListener('animationend', () => el.classList.remove('fresh'), { once: true });
    el.animate([{ opacity: 0, transform: 'translateY(-8px)' }, { opacity: 1, transform: 'none' }], { duration: MS.long, easing: EASE.out });
  });
}

/** Same project, seen at once on every screen. */
export function patchProject(id: string, body: Input<'patchProject'>): void {
  const view = viewOf(id)!;
  const before = Object.fromEntries(Object.keys(body).map((k) => [k, view.project[k as keyof typeof view.project]])) as Input<'patchProject'>;
  keep(command('patchProject', id, before));
  update(() => (S.projects = S.projects.map((p) => (p === view ? { ...p, project: { ...p.project, ...body } as typeof p.project } : p))));
  send('patchProject', id, body).catch(failed);
}
export function setProjectNote(id: string, text: string): void {
  const view = viewOf(id)!;
  const next = trim(text);
  keep(command('noteProject', id, view.project.note?.text ?? null));
  send('noteProject', id, next || null).then(() => pull(), failed);
}
export function setIcon(id: string, body: Input<'icon'>, said: string = s.toast.icon): void {
  const { icon } = viewOf(id)!.project;
  keep(command('setIcon', id, icon.source === 'emoji' ? { emoji: icon.emoji! } : icon.source === 'chosen' ? { attachment_id: icon.attachment_id! } : icon.source === 'none' ? { initials: true } : {}));
  // Back to the automatic one, only the server knows which it is.
  const next: ProjectIcon | null = body.attachment_id ? { source: 'chosen', attachment_id: body.attachment_id, emoji: null } : body.emoji ? { source: 'emoji', attachment_id: null, emoji: body.emoji } : body.initials ? { source: 'none', attachment_id: null, emoji: null } : null;
  if (next) commit(() => (S.projects = S.projects.map((p) => (p.project.id === id ? { ...p, project: { ...p.project, icon: next } } : p))));
  send('setIcon', id, body).then(() => {
    void pull();
    void details.invalidateQueries({ queryKey: ['project', id] });
    toast(said, s.app.undo, () => void undo());
  }, failed);
}

// Copying: a person starts the agent, never the board. The short text is enough for one; the long one is for anything else.

export async function resume(id: string): Promise<void> {
  await platform.copyText(resumeText(taskOf(id)!));
  say(s.task.copied);
}
export async function copyFull(id: string): Promise<void> {
  const t = taskOf(id)!;
  const { description } = await details.fetchQuery({ queryKey: ['task', id], queryFn: () => send('task', id) });
  const lines = [
    s.full.head(t.key, t.title, nameOf(t.project_id)),
    s.full.state(t.status),
    blocked(t) && s.full.blocked(whyOf(t)),
    t.note && s.full.left(t.note.author.name, t.note.text),
    description.body.trim(),
    ...kidsOf(id).map((x) => `- ${x.key} ${x.title}: ${x.status}`),
  ];
  await platform.copyText(lines.filter(Boolean).join('\n'));
  toast(s.toast.copiedFull);
}

// Moving around.

const fade = (el: Element | null) => el?.animate([{ opacity: 0 }, { opacity: 1 }], 140);

export function go(view: 'home' | 'board'): void {
  if (S.view === view && !S.page && !S.life.page) return;
  closing.now();
  skip();
  commit(() => {
    S.view = view;
    S.page = null;
    S.life.page = false;
    S.q = '';
    S.sel = [];
  });
  if (!lastInputWasKeyboard()) fade(document.querySelector('.view.on'));
  if (view === 'board' && !S.shown) void catchUp();
}

export function replayMoves(): void {
  closing.now();
  if (S.view === 'board') return void catchUp();
  S.shown = false;
  go('board');
}

/** Into a project: its logo goes from the row to the top of the page. */
export function pick(chosen: string[], view = S.view): void {
  skip();
  closing.now();
  // Always in the order of the list, not in the order they were touched.
  const ids = S.projects.map((p) => p.project.id).filter((id) => chosen.includes(id));
  const before = where();
  const one = ids.length === 1 ? ids[0]! : null;
  const logo = one && !lastInputWasKeyboard() && !reduced() ? rowEl(one)?.querySelector('.logo')?.getBoundingClientRect() : undefined;
  commit(() => {
    S.pick = ids;
    S.sel = [];
    S.page = null;
    S.life.page = false;
    S.view = view;
  });
  savePrefs();
  const after = where();
  if (after === 'project' && one) {
    markProject(one);
    enter.from(logo);
  }
  if (before !== after && !lastInputWasKeyboard()) fade(document.querySelector('.view.on'));
}
export const enter = { from: (_logo: DOMRect | undefined): void => {}, logo: (_from: DOMRect | undefined): void => {} };
export const togglePick = (id: string): void => pick(S.pick.includes(id) ? S.pick.filter((x) => x !== id) : [...S.pick, id]);

/** Subtasks come out of their task and go to their own column, and go back into it. */
export function showSubs(on: boolean): void {
  if (on === S.subs) return;
  skip();
  const subs = [...S.tasks.values()].filter((t) => t.parent);
  const box = (id: string) => {
    const el = cardEl(id);
    return visible(el) ? rectOf(el) : null;
  };
  const host = document.getElementById('board')!.getBoundingClientRect();
  const near = (r: Rect | null): r is Rect => !!r && r.y < host.bottom - 30 && r.y + r.h > host.top;
  const under = (up: Rect, r: Rect): Rect => ({ ...r, x: up.x + 8, y: up.y + up.h - r.h });
  const was = on ? [] : subs.flatMap((t) => {
        const r = box(t.id);
        return near(r) ? [{ t, r, node: cardEl(t.id)!.cloneNode(true) as HTMLElement }] : [];
      });
  commit(() => (S.subs = on));
  savePrefs();
  if (lastInputWasKeyboard() || reduced()) return;
  if (on) {
    for (const t of subs) {
      const up = box(t.parent!.id);
      const r = box(t.id);
      const el = cardEl(t.id);
      if (near(up) && near(r)) travel(t.id, { from: { rect: under(up, r), node: el!.cloneNode(true) as HTMLElement }, toEl: el!, fadeIn: true, grab: true });
    }
  } else for (const { t, r, node } of was) if (near(box(t.parent!.id))) travel(t.id, { from: { rect: r, node }, toRect: () => under(box(t.parent!.id) ?? r, r), fadeOut: true });
}

export const placeOf = (el: Element | null | undefined): Place => (el ?? document.getElementById('add')!).getBoundingClientRect();
