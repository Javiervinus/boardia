import { LIMITS, newId, type Input, type Project, type ProjectIcon, type ProjectOverview, type Space, type Task } from '@task-board/core';
import { EASE, MS } from '@task-board/tokens';
import { addTo, closing, jiraHint, keep, opening, pick, toTask, undo } from './actions.ts';
import { landChip, showChip } from './chip.ts';
import { commit, folderEl, rowEl, visible } from './commit.ts';
import { external, inInbox, kidsOf, nextOf, onInbox, projectsIn, taskOf, tasksOf, viewOf, waiting, where } from './derive.ts';
import { closePopup, lastInputWasKeyboard } from './menu.ts';
import { reduced } from './motion.ts';
import { putTask, S, savePrefs, update, without } from './store.ts';
import { s } from './strings/index.ts';
import { api, command, denied, details, failed, pull, send, toast, type Command } from './sync.ts';
import { norm } from './words.ts';

// The list of projects is changed where it is read: folders, projects, and the tasks that go from one to another.
// Every change shows at once, and one undo takes it back.

const back = (): void => void undo();
const ease = (el: Element | null | undefined, from: number) => reduced() || el?.animate([{ opacity: from }, { opacity: 1 }], { duration: MS.mid, easing: EASE.out });
const show = (el: Element | null | undefined) => el?.scrollIntoView({ block: 'nearest' });
const tell = (text: string) => toast(text, s.app.undo, back);

async function save(...commands: Command[]): Promise<boolean> {
  try {
    for (const { op, args } of commands) await (send as (op: Command['op'], ...args: unknown[]) => Promise<unknown>)(op, ...args);
    return true;
  } catch (error) {
    failed(error);
    return false;
  }
}

const setProject = (id: string, body: Partial<Project>): void => void (S.projects = S.projects.map((p) => (p.project.id === id ? { ...p, project: { ...p.project, ...body } } : p)));
const setSpace = (id: string, body: Partial<Space>): void => void (S.spaces = S.spaces.map((x) => (x.id === id ? { ...x, ...body } : x)));
export const spaceOf = (id: string | undefined): Space | undefined => S.spaces.find((x) => x.id === id);
/** Also the paused ones, which are not in its rows. */
export const allIn = (spaceId: string): ProjectOverview[] => S.projects.filter((p) => p.project.space_id === spaceId);
/** A folder that another tool fills stays, hidden from the agents. */
export const held = (spaceId: string): boolean => allIn(spaceId).some((p) => p.project.origin !== 'local');

// The last project a task went to.

const LAST = 'task-board.last';
/** A place for tasks of his own: not filled by another tool, not the one for what has no project. */
export const takes = (id: string | null | undefined): boolean => {
  const p = id ? viewOf(id)?.project : undefined;
  return !!p && p.status !== 'paused' && p.origin === 'local' && !p.is_inbox;
};
export const lastUsed = (): string | undefined => [localStorage.getItem(LAST)].find(takes) ?? undefined;
export const remember = (id: string): void => void (takes(id) && localStorage.setItem(LAST, id));

// Folders open and close.

export function setFold(id: string, shut: boolean): void {
  commit(() => (S.fold = shut ? new Set([...S.fold, id]) : without(S.fold, id)));
  savePrefs();
  if (!shut && !lastInputWasKeyboard()) ease(folderEl(id)?.parentElement?.querySelector('.rows'), 0);
}

// A task, from the row of its project.

export function askIn(id: string | null): void {
  if (id && denied()) return;
  commit(() => {
    S.ask = id;
    const p = viewOf(id ?? undefined);
    if (p) S.fold = without(S.fold, p.project.space_id);
  });
  if (id) show(rowEl(id));
}

export function answer(id: string, text: string): void {
  const title = text.trim();
  askIn(null);
  rowEl(id)?.focus({ preventScroll: true });
  if (!title) return;
  const { project } = viewOf(id)!;
  remember(id);
  void addTo(project, title, undefined, (task) => {
    const first = nextOf(id)?.id === task.id;
    if (first) ease(rowEl(id)?.querySelector('.r-next'), 0.2);
    return first;
  });
}

// Projects.

export interface Made {
  name: string;
  space: string;
  key: string;
  icon: ProjectIcon;
}
export const NO_ICON: ProjectIcon = { source: 'initials', attachment_id: null, emoji: null };
const iconBody = (icon: ProjectIcon): Input<'icon'> => (icon.emoji ? { emoji: icon.emoji } : icon.source === 'chosen' ? { attachment_id: icon.attachment_id! } : icon.source === 'none' ? { initials: true } : {});

/** It is here before the server answers. `quiet`: its undo goes with what comes next. */
export function makeProject({ name, space, key, icon }: Made, { ask = false, quiet = false } = {}): string {
  const id = newId();
  const now = new Date().toISOString();
  const project: Project = {
    id, key, name, icon, space_id: space, space: spaceOf(space)!.name, summary: '', audience: '', goal: '', status: 'active', position: '', note: null, home_page_id: null,
    origin: 'local', connection_id: null, is_inbox: false, version: 1, created_at: now, updated_at: now, archived_at: null,
  };
  if (!quiet) keep(command('archiveProject', id));
  commit(() => {
    S.projects = [...S.projects, { project, left: { state: 'none' }, left_task: null, health: [], half_done: [], counts: { open: 0, doing: 0, blocked: 0, overdue: 0 }, launch: { open: 0, total: 0 }, last_activity_at: null, last_commit_at: null, pages: [] }];
    S.draft = null;
    S.ask = ask ? id : null;
  });
  remember(id);
  void save(command('createProject', { id, key, name, space }), ...(icon.source === 'initials' ? [] : [command('setIcon', id, iconBody(icon))])).then(() => pull());
  return id;
}

export function changeProject(id: string, next: Made): void {
  const { project } = viewOf(id)!;
  const body: Input<'patchProject'> = { ...(next.name !== project.name && { name: next.name }), ...(next.key !== project.key && { key: next.key }), ...(next.space !== project.space_id && { space: next.space }) };
  const face = JSON.stringify(next.icon) !== JSON.stringify(project.icon);
  if (!face && !Object.keys(body).length) return;
  const was: Input<'patchProject'> = { ...(body.name && { name: project.name }), ...(body.key && { key: project.key }), ...(body.space && { space: project.space_id, ...spotOf(id) }) };
  const patch = Object.keys(body).length > 0;
  keep(...(patch ? [command('patchProject', id, was)] : []), ...(face ? [command('setIcon', id, iconBody(project.icon))] : []));
  commit(() => {
    setProject(id, { name: next.name, key: next.key, icon: next.icon });
    if (body.space) reorder(id, next.space, null);
  });
  void save(...(patch ? [command('patchProject', id, body)] : []), ...(face ? [command('setIcon', id, iconBody(next.icon))] : [])).then((ok) => {
    if (ok) tell(s.form.saved);
    void pull();
    void details.invalidateQueries({ queryKey: ['project', id] });
  });
}

/** The neighbour that says where a project is, to put it back there. */
function spotOf(id: string): { before: string } | { after: string } | object {
  const list = projectsIn(viewOf(id)!.project.space_id).map((p) => p.project.id);
  const at = list.indexOf(id);
  return list[at + 1] ? { before: list[at + 1]! } : list[at - 1] ? { after: list[at - 1]! } : {};
}

/** On the screen only. The hand uses it while it carries a project. */
export function reorder(id: string, space: string, before: string | null): void {
  setProject(id, { space_id: space, space: spaceOf(space)!.name });
  const item = viewOf(id)!;
  const rest = S.projects.filter((p) => p !== item);
  const at = before ? rest.findIndex((p) => p.project.id === before) : rest.length;
  S.projects = [...rest.slice(0, at), item, ...rest.slice(at)];
}

/** After a change of place: the server hears where it is now, and undo knows where it was. */
export function savePlace(id: string, was: { space: string; spot: object }): void {
  const { project } = viewOf(id)!;
  const moved = was.space !== project.space_id;
  keep(command('patchProject', id, { ...(moved && { space: was.space }), ...was.spot }));
  void save(command('patchProject', id, { ...(moved && { space: project.space_id }), ...spotOf(id) })).then(() => pull());
  if (!moved) return;
  const [from, to] = [spaceOf(was.space)!, spaceOf(project.space_id)!];
  tell(s.list.moved(project.name, to.name, from.agents_can_read === to.agents_can_read ? null : to.agents_can_read));
}
export const placeNow = (id: string): { space: string; spot: object } => ({ space: viewOf(id)!.project.space_id, spot: spotOf(id) });

export function toFolder(id: string, space: string): void {
  const was = placeNow(id);
  if (was.space === space) return;
  commit(() => {
    reorder(id, space, null);
    S.fold = without(S.fold, space);
  });
  savePrefs();
  savePlace(id, was);
}

export function shiftProject(id: string, step: 1 | -1): void {
  const { project } = viewOf(id)!;
  const list = projectsIn(project.space_id).map((p) => p.project.id);
  const at = list.indexOf(id);
  if (project.origin !== 'local' || !list[at + step] || denied()) return;
  const was = placeNow(id);
  commit(() => reorder(id, project.space_id, (step < 0 ? list[at - 1] : list[at + 2]) ?? null));
  savePlace(id, was);
}

const mains = (id: string) => tasksOf(id).filter((t) => !t.parent).length;
const dropTasks = (projects: string[]) => void (S.tasks = new Map([...S.tasks].filter(([, t]) => !projects.includes(t.project_id))));

export function archiveProject(id: string): void {
  if (denied()) return;
  const { project } = viewOf(id)!;
  const n = mains(id);
  if (S.pick.includes(id)) pick([], 'home');
  keep(command('restoreProject', id));
  commit(() => {
    S.projects = S.projects.filter((p) => p.project.id !== id);
    dropTasks([id]);
  });
  void save(command('archiveProject', id)).then(() => pull());
  tell(s.list.archived(project.name, n));
}

// Folders.

export function newFolder(): void {
  if (denied()) return;
  closing.now();
  if (where() !== 'home') pick([], 'home');
  const id = newId();
  commit(() => (S.naming = { id, born: true }));
  show(folderEl(id));
  ease(folderEl(id), 0);
}

export const rename = (id: string): void => void (denied() || update(() => (S.naming = { id, born: false })));

/** False when the name belongs to another folder and the box stays open. `away`: the focus already went somewhere else. */
export function named(text: string, away = false): boolean {
  const { id, born } = S.naming!;
  const name = text.trim().replace(/\s+/g, ' ');
  const twin = S.spaces.find((x) => x.id !== id && norm(x.name) === norm(name));
  if (twin && name && !away) {
    toast(s.list.twin(twin.name));
    return false;
  }
  const old = spaceOf(id)?.name;
  const good = !!name && !twin && name !== old;
  commit(() => {
    S.naming = null;
    if (good && born) S.spaces = [...S.spaces, { id, name, slug: id, position: '', agents_can_read: true, export_enabled: true, push_details: false, find_icons: true, version: 1, archived_at: null, outside_work: false }];
    else if (good) setSpace(id, { name });
  });
  if (good) {
    keep(born ? command('archiveSpace', id) : command('patchSpace', id, { name: old! }));
    void save(born ? command('createSpace', { id, name, agents_can_read: true }) : command('patchSpace', id, { name })).then(() => pull());
  }
  if (!away) folderEl(id)?.querySelector<HTMLElement>('.f-name')?.focus({ preventScroll: true });
  return true;
}

export const folderSpot = (id: string): object => {
  const at = S.spaces.findIndex((x) => x.id === id);
  return S.spaces[at + 1] ? { before: S.spaces[at + 1]!.id } : S.spaces[at - 1] ? { after: S.spaces[at - 1]!.id } : {};
};
export function saveFolderPlace(id: string, was: object): void {
  keep(command('patchSpace', id, was));
  void save(command('patchSpace', id, folderSpot(id))).then(() => pull());
}
/** On the screen only. */
export function placeFolder(id: string, at: number): void {
  const rest = S.spaces.filter((x) => x.id !== id);
  S.spaces = [...rest.slice(0, at), spaceOf(id)!, ...rest.slice(at)];
}
export function shiftFolder(id: string, step: 1 | -1): void {
  const was = folderSpot(id);
  commit(() => placeFolder(id, S.spaces.findIndex((x) => x.id === id) + step));
  saveFolderPlace(id, was);
}

export function setSeen(id: string, on: boolean): void {
  keep(command('patchSpace', id, { agents_can_read: !on }));
  commit(() => setSpace(id, { agents_can_read: on }));
  void save(command('patchSpace', id, { agents_can_read: on })).then((ok) => ok && tell(s.list.seen(spaceOf(id)!.name, on)));
}

export function archiveFolder(id: string): void {
  const { name } = spaceOf(id)!;
  const gone = allIn(id).map((p) => p.project.id);
  if (gone.some((x) => S.pick.includes(x))) pick([], 'home');
  keep(command('restoreSpace', id));
  commit(() => {
    S.spaces = S.spaces.filter((x) => x.id !== id);
    S.projects = S.projects.filter((p) => !gone.includes(p.project.id));
    dropTasks(gone);
  });
  void save(command('archiveSpace', id)).then((ok) => {
    if (ok) tell(gone.length ? s.list.archivedFolder(name, gone.length) : s.list.dropped(name));
    void pull();
  });
}

/** Out of the archive, to where it was. */
export async function bringBack(kind: 'folder' | 'project', id: string, name: string): Promise<void> {
  if (denied() || !(await save(command(kind === 'folder' ? 'restoreSpace' : 'restoreProject', id)))) return;
  keep(command(kind === 'folder' ? 'archiveSpace' : 'archiveProject', id));
  await pull();
  const p = viewOf(id)?.project;
  if (p) update(() => (S.fold = without(S.fold, p.space_id)));
  const el = kind === 'folder' ? folderEl(id)?.parentElement : rowEl(id);
  show(el);
  ease(el, 0);
  tell(s.list.back(name, p ? spaceOf(p.space_id)!.name : null));
}
export const readShelf = () => api().shelf();

// Several tasks at once.

/** What can be chosen, in the order it is on the screen. */
const PICKABLE = '#board .card[data-id], #project [data-open], #project .so[data-id]';
export const idOf = (el: HTMLElement): string => el.dataset.id ?? el.dataset.open!;
export const pickable = (el: Element | null): HTMLElement | null => el?.closest<HTMLElement>(PICKABLE) ?? null;
const choosable = (): string[] =>
  [...new Set([...document.querySelectorAll<HTMLElement>(PICKABLE)].filter(visible).map(idOf))].filter((id) => {
    const t = taskOf(id);
    return t && !external(t) && !t.parent;
  });
let anchor: string | null = null;

/** `range`: everything from the last one touched to this one. */
export function choose(id: string, range = false): void {
  const task = taskOf(id);
  if (!task || denied()) return;
  if (external(task)) return jiraHint(id);
  if (task.parent) return toast(s.sort.sub, s.sort.toTask, () => toTask(id));
  const all = choosable();
  const [from, to] = [all.indexOf(anchor ?? ''), all.indexOf(id)];
  update(() => {
    S.sel = range && from >= 0 && to >= 0 ? [...new Set([...S.sel, ...all.slice(Math.min(from, to), Math.max(from, to) + 1)])] : S.sel.includes(id) ? S.sel.filter((x) => x !== id) : [...S.sel, id];
    if (S.sel.length) S.toast = null;
  });
  anchor = id;
}
export const chooseAll = (ids: string[]): void => void (denied() || update(() => Object.assign(S, { sel: ids, toast: null })));
export function clear(): void {
  anchor = null;
  if (S.sel.length) update(() => (S.sel = []));
}

/** The tasks take the code of their new project; the old one still opens them. Their subtasks go along. */
export async function moveTo(ids: readonly string[], project: string, { from, made = false }: { from?: { x: number; y: number } | undefined; made?: boolean | undefined } = {}): Promise<void> {
  const list = ids.flatMap((id) => taskOf(id) ?? []).filter((t) => t.project_id !== project && !t.parent && !external(t));
  const goal = viewOf(project)?.project;
  closePopup();
  if (!goal || !list.length) return clear();
  if (denied()) return landChip(null);
  const was = list.map((t) => ({ task: t.id, project: t.project_id }));
  // From «Por ordenar» the old code means nothing: the line says only where it went.
  const sorted = list.length === 1 && inInbox(list[0]);
  const open = S.open && ids.includes(S.open) && inInbox(taskOf(S.open)) && onInbox() ? taskOf(S.open)! : undefined;
  const order = open ? waiting(open.project_id).map((t) => t.id) : [];
  if (from && !reduced()) {
    showChip(list.length === 1 ? list[0]!.title : s.sort.chosen(list.length), null, from.x - 14, from.y - 4);
    commit(() => (S.fold = without(S.fold, goal.space_id)));
    show(rowEl(project));
    landChip(rowEl(project), MS.long);
  }
  remember(project);
  anchor = null;
  const move = (t: Task): Task[] => [t, ...kidsOf(t.id)].map((x) => ({ ...x, project_id: project }));
  commit(() => {
    putTask(...list.flatMap(move));
    S.sel = [];
  });
  if (open) nextUp(open.id, order);
  try {
    const { tasks, subtasks } = await send('moveTasks', was.map(({ task }) => ({ task, project })));
    keep(command('moveTasks', was), ...(made ? [command('archiveProject', project)] : []));
    update(() => putTask(...tasks));
    tell(tasks.length === 1 ? (sorted ? s.sort.landed(goal.name) : s.sort.newKey(list[0]!.key, tasks[0]!.key, goal.name)) : s.sort.moved(tasks.length, goal.name, subtasks));
    for (const { id } of list) void details.invalidateQueries({ queryKey: ['task', id] });
    void pull();
  } catch (error) {
    failed(error);
  }
}

/** Sorting ten is the same gesture ten times: the one below opens by itself, or the one above after the last. When none is left, the list says so. */
function nextUp(id: string, order: string[]): void {
  const i = order.indexOf(id);
  const left = (x: string) => x !== id && inInbox(taskOf(x));
  const next = order.slice(i + 1).find(left) ?? order.slice(0, i).reverse().find(left);
  if (next) opening.card(next);
  else closing.now();
  if (reduced()) return;
  requestAnimationFrame(() => {
    const el = document.querySelector(next ? '#detail .d-in' : '#project .so-none');
    el?.animate([{ opacity: 0, transform: `translateY(${next ? 10 : 8}px)` }, { opacity: 1, transform: 'none' }], { duration: next ? MS.mid : MS.long, easing: EASE.out });
  });
}

export const cleanName = (text: string): string => text.trim().replace(/\s+/g, ' ').slice(0, LIMITS.title);
