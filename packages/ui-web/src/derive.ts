import { field, isOpen, ORIGINS, parseQuery, passes, rank, tasksOnly, type Filterable, type FindField, type FindFilters, type NamedProject, type JiraItem, type JiraState, type LeftState, type Origin, type Project, type ProjectOverview, type ResumeNote, type Status, type StatusCategory, type Task } from '@task-board/core';
import { halfway, S, type BoardFilter, type Entry } from './store.ts';
import { s } from './strings/index.ts';
import { ago, days, level, norm, onDay } from './words.ts';

/** Everything the screens say about the data. It reads what is in memory, so a change shows at once. */
interface Index {
  kids: Map<string, Task[]>;
  byProject: Map<string, Task[]>;
}
const indexes = new WeakMap<ReadonlyMap<string, Task>, Index>();
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function index(): Index {
  let found = indexes.get(S.tasks);
  if (found) return found;
  found = { kids: new Map(), byProject: new Map() };
  const add = (map: Map<string, Task[]>, key: string, task: Task) => void (map.get(key)?.push(task) ?? map.set(key, [task]));
  for (const task of S.tasks.values()) {
    if (!outside(task)) add(found.byProject, task.project_id, task);
    if (task.parent) add(found.kids, task.parent.id, task);
  }
  for (const list of found.kids.values()) list.sort((a, b) => compare(a.sub_position ?? '', b.sub_position ?? '') || compare(a.id, b.id));
  indexes.set(S.tasks, found);
  return found;
}

const NONE: Task[] = [];
export const taskOf = (id: string | null | undefined): Task | undefined => (id ? S.tasks.get(id) : undefined);
export const viewOf = (id: string | undefined): ProjectOverview | undefined => S.projects.find((p) => p.project.id === id);
export const nameOf = (projectId: string): string => viewOf(projectId)?.project.name ?? '';
export const tasksOf = (projectId: string): Task[] => index().byProject.get(projectId) ?? NONE;
export const kidsOf = (id: string): Task[] => index().kids.get(id) ?? NONE;
export const opened = (t: Task): boolean => isOpen(t.category);
export const blocked = (t: Task): boolean => !!t.block && opened(t);
/** Brought from another tool: it is read here and edited there. */
export const external = (t: Task): boolean => t.origin !== 'local';

const items = new WeakMap<JiraState, Map<string, JiraItem>>();
/** What Jira said of a task the last time it was read. */
export const jiraItemOf = (t: Task): JiraItem | undefined => {
  if (!S.jira || !external(t)) return;
  if (!items.has(S.jira)) items.set(S.jira, new Map(S.jira.items.map((x) => [x.key, x])));
  return items.get(S.jira)!.get(t.key);
};
const itemOf = jiraItemOf;
export const sprintOf = (t: Task): string | null => itemOf(t)?.sprint ?? null;
/** Assigned to him in Jira. A list saved before the board knew it counts as his. */
export const isMine = (t: Task): boolean => itemOf(t)?.mine !== false;
/** Assigned in Jira, but not for now, or someone else's that only comes for its parent row. It is only in the lane. */
export const outside = (t: Task): boolean => external(t) && ((!!S.jira?.sprints.length && !sprintOf(t)) || !isMine(t));
/** Everything of his that came from Jira and is a task by itself. */
export const jiraTops = (): Task[] => [...S.tasks.values()].filter((t) => external(t) && !t.parent && isMine(t)).sort(inOrder);
/** His in the sprint: assigned to him, and not a parent whose work lives in its subtasks. */
export const jiraMine = (): Task[] =>
  [...S.tasks.values()].filter((t) => external(t) && isMine(t) && (!S.jira?.sprints.length || !!sprintOf(t)) && !kidsOf(t.id).length).sort(inOrder);
/** The board shows nothing but what comes from Jira. */
export const onlyJira = (): boolean => S.pick.length === 1 && S.pick[0] === S.jira?.project_id;
/** How many of his in the sprint are done. */
export const sprintDone = (): [number, number] => {
  const list = S.jira?.sprints.length ? jiraMine() : [];
  return [list.filter((t) => t.category === 'done').length, list.length];
};

export const statusOf = (category: StatusCategory): Status | undefined => S.statuses.find((x) => x.category === category);
export const columns = (): Status[] => S.statuses.filter((x) => x.category !== 'canceled');

const placeOf = (t: Task) => S.play?.over.get(t.id) ?? t;
const inOrder = (a: Task, b: Task) => compare(placeOf(a).position, placeOf(b).position) || compare(a.id, b.id);
export const inColumn = (statusId: string): Task[] => [...S.tasks.values()].filter((t) => placeOf(t).status_id === statusId && !external(t)).sort(inOrder);
export const jiraColumn = (statusId: string): Task[] => [...S.tasks.values()].filter((t) => t.status_id === statusId && external(t) && !outside(t)).sort(inOrder);

/** The last thing that happened to a task, or to any of its subtasks. */
export const newsOf = (t: Task): string => kidsOf(t.id).reduce((at, x) => (x.updated_at > at ? x.updated_at : at), t.updated_at);
export const quietOf = (p: ProjectOverview): 0 | 1 | 2 | 3 => (lastOf(p) ? level(days(lastOf(p)!)) : 3);
const boardNews = (p: ProjectOverview) => tasksOf(p.project.id).reduce((at, t) => (t.updated_at > at ? t.updated_at : at), p.project.note?.at ?? '');
export const lastOf = (p: ProjectOverview): string | null => [boardNews(p), p.last_activity_at ?? ''].sort().at(-1) || null;

export const doneOf = (id: string): [number, number] => {
  const list = kidsOf(id).filter((x) => x.category !== 'canceled');
  return [list.filter((x) => x.category === 'done').length, list.length];
};

/** Half done: in progress, or not started as a whole but with subtasks that already moved. */
export const half = (t: Task): boolean => !t.parent && (t.category === 'doing' || ((t.category === 'todo' || t.category === 'backlog') && kidsOf(t.id).some((x) => x.category === 'doing' || x.category === 'done')));
const newest = (a: Task, b: Task) => compare(newsOf(b), newsOf(a));
/** The project is in a space kept outside work, like Vida. */
export const apart = (projectId: string | undefined): boolean => {
  const spaceId = viewOf(projectId)?.project.space_id;
  return !!spaceId && !!S.spaces.find((space) => space.id === spaceId)?.outside_work;
};
/** With nothing chosen, the work: what is outside it shows only when he chooses it. */
export const inPick = (projectId: string): boolean => (S.pick.length ? S.pick.includes(projectId) : !apart(projectId));
const running = (projectId: string) => viewOf(projectId)?.project.status !== 'paused';
export const halves = (): Task[] => [...S.tasks.values()].filter((t) => half(t) && !outside(t) && running(t.project_id) && inPick(t.project_id)).sort(newest);
export const halvesOf = (projectId: string): Task[] => tasksOf(projectId).filter(half).sort(newest);

/** What to do next in a project: what is due within a week, what is half done, what it needs to launch, the first one waiting, and what is blocked when there is nothing else. */
export function nextOf(projectId: string): Task | undefined {
  const list = tasksOf(projectId).filter((t) => !t.parent && opened(t)).sort((a, b) => TURN.indexOf(a.category) - TURN.indexOf(b.category) || inOrder(a, b));
  const free = list.filter((t) => !t.block);
  const due = free.filter((t) => t.due_date && days(t.due_date) >= -7).sort((a, b) => compare(a.due_date!, b.due_date!));
  return due[0] ?? free.filter(half).sort(newest)[0] ?? free.find((t) => t.for_launch) ?? free[0] ?? list[0];
}
const TURN: StatusCategory[] = ['doing', 'todo', 'backlog'];

/** What the list says on top: how much is open, started and due. */
export function leadOf(): { open: number; started: number; late: number; soon: number } {
  const list = [...S.tasks.values()].filter((t) => !t.parent && opened(t) && !outside(t) && running(t.project_id) && inPick(t.project_id));
  const due = list.flatMap((t) => (t.due_date ? [days(t.due_date)] : []));
  return { open: list.length, started: list.filter(half).length, late: due.filter((n) => n > 0).length, soon: due.filter((n) => n <= 0 && n >= -7).length };
}

/** The first sentence, without its end. */
export const firstOf = (text: string): string => text.trim().split(/(?<=[.!?:])\s/)[0]!.replace(/[.:]$/, '');

/** For launch is a mark on tasks. A subtask under a marked task counts with it. */
const ORDER: StatusCategory[] = ['doing', 'todo', 'backlog', 'done', 'canceled'];
export const launchOf = (projectId: string): Task[] =>
  tasksOf(projectId)
    .filter((t) => t.for_launch && !taskOf(t.parent?.id)?.for_launch)
    .sort((a, b) => ORDER.indexOf(a.category) - ORDER.indexOf(b.category) || newest(a, b));
export const missing = (projectId: string): number => launchOf(projectId).filter(opened).length;

export function whyOf(t: Task): string {
  const { reason, by } = t.block!;
  return reason || (!by || by.state === 'archived' ? s.block.gone : by.state === 'canceled' ? s.block.canceled : s.block.missing(taskOf(by.id)?.title ?? by.title));
}

export const who = (author: { id: string; name: string }): string => (author.id === S.me?.id ? s.app.you : author.name);

/**
 * What it waits for, always next to the hourglass, which already says it waits. A reason is what he wrote under «Qué
 * espera», as he wrote it; a task it waits for reads «Espera «título»».
 */
export function waitOf(t: Task): string {
  const why = whyOf(t);
  return t.block!.reason ? why.charAt(0).toUpperCase() + why.slice(1) : why;
}

/** The reason as the start of a longer sentence. */
export const whyOpen = (text: string): string => text.replace(/(?<!\.)\.$/, '');

/** Where something was left. The board never writes a note by itself. */
export interface Left {
  text: string;
  none: boolean;
  by: string;
  extra: string;
}
const byLine = (note: ResumeNote) => s.left.by(who(note.author), ago(note.at));
/** Filled by another tool that is not connected yet. */
export const unconnected = ({ origin, connection_id }: Project): string => (origin === 'jira' ? (S.jira ? '' : s.jira.connectFirst) : origin === 'local' || connection_id ? '' : s.left.connect(ORIGINS[origin as Origin] ?? origin));
export function leftText(left: LeftState, task?: Task): Left {
  if (task && external(task)) return { text: task.status, none: false, by: '', extra: s.jira.change(onDay(newsOf(task))) };
  if (left.state === 'current' || left.state === 'stale') return { text: left.note.text, none: false, by: byLine(left.note), extra: left.state === 'stale' ? s.left.stale(left.commits_after) : '' };
  if (left.state === 'none') return { text: s.left.noData, none: true, by: '', extra: '' };
  const { kind, title, at } = left.last;
  const [done, total] = task ? doneOf(task.id) : [0, 0];
  return { text: s.left.none(done, total), none: true, by: '', extra: kind === 'commit' && title ? s.left.commit(title, onDay(at)) : s.left.change(onDay(at)) };
}
/** What is known about a task without opening it. */
export function leftState(t: Task): LeftState {
  const p = viewOf(t.project_id);
  if (p?.left_task?.id === t.id && 'note' in p.left && p.left.note.at === t.note?.at) return p.left;
  return t.note ? { state: 'current', note: t.note } : { state: 'observed', last: { kind: 'change', title: null, at: newsOf(t) } };
}

/** Also the ones it had before. A picture saved by an older version does not have them. */
export const keysOf = (t: Task): string => [t.key, ...(t.former_keys ?? [])].join(' ');
/** A project by every name it is called: its name, its code and the ones it had before. */
export const namedProjects = (): NamedProject[] => S.projects.map((p) => ({ id: p.project.id, names: [p.project.name, p.project.key, ...(p.project.former ?? [])] }));
/** Where the words of a search are looked for in a task. The title and the keys weigh most. */
export const taskFields = (t: Task): FindField[] => [
  field(t.title, 3),
  field(keysOf(t), 3),
  field(nameOf(t.project_id)),
  field(t.labels.map((l) => l.name).join(' '), 2),
  field(t.block?.reason),
  field(t.note?.text),
  field(external(t) ? t.status : null),
];
/** What the filter words of a search look at: «bloqueadas», «para lanzar», «hechas esta semana». */
export const filterableOf = (t: Task): Filterable => ({
  project_id: t.project_id,
  blocked: blocked(t),
  for_launch: t.for_launch,
  category: t.category,
  // «Empezadas» counts what «Hoy» counts: in progress, or to do with a part of it moving.
  started: t.category === 'doing' || half(t),
  closed_at: t.closed_at ?? (t.category === 'done' ? (jiraItemOf(t)?.since ?? null) : null),
});

interface Filtered {
  q: string;
  projects: ProjectOverview[];
  tasks: Set<string>;
  named: Set<string>;
}
const filtered = new WeakMap<ReadonlyMap<string, Task>, Map<string, Filtered>>();
/** What a text leaves on the board, by the same rules as the search. Worked out once for each text. */
function filterFor(text: string): Filtered {
  const q = text.trim();
  let kept = filtered.get(S.tasks);
  if (!kept) filtered.set(S.tasks, (kept = new Map()));
  const last = kept.get(q);
  if (last && last.projects === S.projects) return last;
  const asked = parseQuery(q, namedProjects());
  const tasks = [...S.tasks.values()];
  const look = (words: string[], filters: FindFilters) => {
    const allowed = tasks.filter((t) => passes(filterableOf(t), filters));
    return words.length ? rank(allowed, taskFields, words) : { hits: allowed.map((item) => ({ item })), some: false };
  };
  let found = look(asked.words, asked.filters);
  // «Hecha en casa» may be a title, not a filter.
  if (!found.hits.length && asked.words.length && Object.keys(asked.filters).length) {
    const plain = look(asked.all, {});
    if (!plain.some) found = plain;
  }
  const named = tasksOnly(asked.filters) || !asked.words.length ? [] : rank(namedProjects().filter((p) => !asked.filters.project || p.id === asked.filters.project), (p) => [field(p.names.join(' '))], asked.words).hits;
  const result = { q, projects: S.projects, tasks: new Set(found.hits.map((x) => x.item.id)), named: new Set(named.map((x) => x.item.id)) };
  // The board asks for one text, and the panel for the one being written: a few are enough.
  if (kept.size > 8) kept.clear();
  kept.set(q, result);
  return result;
}
const filter = (): Filtered => filterFor(S.q);

/** What each filter of the panel leaves. «Bloqueadas» is what he searches; the board says «Espera». */
export const FILTERS = {
  blocked: (t: Task): boolean => blocked(t),
  launch: (t: Task): boolean => t.for_launch && opened(t),
  late: (t: Task): boolean => opened(t) && !!t.due_date && days(t.due_date) > 0,
} satisfies Record<Exclude<BoardFilter['id'], 'text'>, (t: Task) => boolean>;
/** The filter of the panel, other than a text: the text is the box over the board. */
const testOf = (): ((t: Task) => boolean) | null => (S.filter && S.filter.id !== 'text' ? FILTERS[S.filter.id] : null);
/** Something narrows the board: a text or a filter. */
export const looking = (): boolean => !!S.q.trim() || !!testOf();
export const hit = (t: Task): boolean => (testOf()?.(t) ?? true) && (!S.q.trim() || filter().tasks.has(t.id));
/** The box over the board has a text and finds no task and no project. */
export const findsNothing = (): boolean => !!S.q.trim() && !filter().tasks.size && !filter().named.size;
export const hitProject = (p: ProjectOverview): boolean => !S.q.trim() || filter().named.has(p.project.id) || tasksOf(p.project.id).some(hit);
export function match(t: Task): boolean {
  const parent = taskOf(t.parent?.id);
  return inPick(t.project_id) && hit(t) && (!t.parent || S.subs || (looking() && !(parent && hit(parent))));
}
/** Done more than a month ago: out of the way until asked for. */
export const isOld = (t: Task): boolean => t.category === 'done' && days(t.closed_at ?? t.updated_at) > 30 && !looking() && !S.old;

/** How many tasks the board would show with a test and a text, without the filter he has now. */
export function onBoard(test: (t: Task) => boolean, text = ''): number {
  const q = text.trim();
  const found = q ? filterFor(q).tasks : null;
  const has = (t: Task) => !found || found.has(t.id);
  let n = 0;
  for (const t of S.tasks.values()) {
    if (t.category === 'canceled' || outside(t) || !inPick(t.project_id) || !has(t) || !test(t)) continue;
    if (t.category === 'done' && days(t.closed_at ?? t.updated_at) > 30 && !q && !S.old) continue;
    const parent = taskOf(t.parent?.id);
    if (t.parent && !S.subs && !(q && !(parent && has(parent)))) continue;
    n++;
  }
  return n;
}

/** The running projects kept outside work, in the order of the list: the first is the one for loose tasks («Día a día»). */
const lifeCache = new WeakMap<ProjectOverview[], { spaces: unknown; list: ProjectOverview[] }>();
export function lifeProjects(): ProjectOverview[] {
  const kept = lifeCache.get(S.projects);
  if (kept && kept.spaces === S.spaces) return kept.list;
  const order = S.spaces.filter((space) => space.outside_work).map((space) => space.id);
  const list = order.flatMap((id) => projectsIn(id));
  lifeCache.set(S.projects, { spaces: S.spaces, list });
  return list;
}

export const where = (): 'blank' | 'board' | 'project' | 'home' | 'life' =>
  S.mode !== 'ready' || !S.projects.length || S.restoring || (halfway() && !S.halfRead)
    ? 'blank'
    : S.life.page && !S.life.hide && lifeProjects().length
      ? 'life'
      : S.view === 'board'
        ? 'board'
        : S.pick.length === 1
          ? 'project'
          : 'home';

/** The project for what has no project yet. */
export const inboxOf = (): ProjectOverview | undefined => S.projects.find((p) => p.project.is_inbox && p.project.status !== 'paused' && p.project.origin === 'local');
export const inInbox = (t: Task | undefined): boolean => !!t && !t.parent && !external(t) && opened(t) && !!viewOf(t.project_id)?.project.is_inbox;
/** What waits there, the newest on top: the last one written is the one in his head. */
export const waiting = (projectId: string): Task[] =>
  tasksOf(projectId)
    .filter((t) => !t.parent && opened(t))
    .sort((a, b) => b.key.localeCompare(a.key, 'en', { numeric: true }));
/** The list of «Por ordenar» is on the screen, not one of its pages. */
export const onInbox = (): boolean => where() === 'project' && !S.page && !!viewOf(S.pick[0])?.project.is_inbox;

/** Running projects of a space, in order. */
export const projectsIn = (spaceId: string): ProjectOverview[] => S.projects.filter((p) => p.project.space_id === spaceId && p.project.status !== 'paused');
export const pickedSpace = () =>
  S.spaces.find((space) => {
    const list = projectsIn(space.id);
    return list.length > 1 && list.length === S.pick.length && list.every((p) => S.pick.includes(p.project.id));
  });

export const moves = (): Entry[] => S.log.filter((e) => e.kind === 'move' && taskOf(e.task)?.category === e.to && e.from && e.from !== 'canceled' && e.to !== 'canceled' && match(taskOf(e.task)!));
export const fresh = (): boolean => S.marks.size + S.rowMarks.size > 0;
export const didWhat = (e: Entry): string => {
  const title = taskOf(e.task)?.title || s.did.someTask;
  return e.kind === 'made' ? s.did.made(title) : e.kind === 'note' ? s.did.noted(title) : e.to === 'done' ? s.did.done(title) : s.did.moved(title, statusOf(e.to!)?.name ?? '');
};
export const sentence = (e: Entry): string => `${e.by} ${didWhat(e)}`;
/** What changed since he last looked, without what is outside work unless he chose it. */
export const news = (): Entry[] =>
  S.log.filter((e) => {
    const projectId = taskOf(e.task)?.project_id;
    return !projectId || !apart(projectId) || S.pick.includes(projectId);
  });
export const recap = (): string => {
  const list = news();
  const count = (test: (e: Entry) => boolean) => list.filter(test).length;
  return s.status.recap(count((e) => e.to === 'done'), count((e) => e.to === 'doing'), count((e) => e.kind === 'made'), count((e) => e.kind === 'note'));
};
