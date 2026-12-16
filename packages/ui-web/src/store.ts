import { APP_VERSION, type ActorRef, type HomeBlock, type HomeBrought, type HomeCompare, type HomeInfo, type JiraState, type Label, type ProjectIcon, type ProjectOverview, type Space, type Status, type StatusCategory, type Task } from '@task-board/core';
import { useSyncExternalStore } from 'react';
import { jiraShape } from './jira.ts';
import type { Version } from './past.ts';
import type { HotkeyState } from './platform/index.ts';
import type { SettingsTab } from './settings.ts';

/** Something another hand left done: a move, a new task or a note. */
export interface Entry {
  seq: number;
  at: string;
  by: string;
  task: string;
  kind: 'made' | 'move' | 'note';
  from?: StatusCategory;
  to?: StatusCategory;
  position?: string;
}

/**
 * The Jira block on this computer: where it sits, its height as a share of the board (null: the usual one), folded and full.
 * Full keeps the rest, so going back leaves it as it was.
 */
export interface LaneView {
  place: 'bottom' | 'top';
  height: number | null;
  folded: boolean;
  full: boolean;
}

export interface Slot {
  id: string;
  status: string;
  index: number;
  height: number;
}

export interface Toast {
  id: number;
  text: string;
  action?: string | undefined;
  run?: (() => void) | undefined;
}

/** A project that is being written. Its row is already in the list. */
export interface Draft {
  name: string;
  space: string;
  icon: ProjectIcon;
}

export interface Data {
  me: ActorRef | null;
  spaces: Space[];
  statuses: Status[];
  labels: Label[];
  projects: ProjectOverview[];
  /** Replaced, never changed in place, so a card only draws again when its task changed. */
  tasks: ReadonlyMap<string, Task>;
  /** Its tasks are also in `tasks`, only to be read. */
  jira: JiraState | null;
  seq: number;
  /** Last time the server answered. */
  at: string;
}

export interface State extends Data {
  mode: 'start' | 'connect' | 'loading' | 'ready';
  offline: string | null;
  /** Why the board of this computer is not running. Shown in place of «Sin conexión». */
  hostError: string | null;
  view: 'home' | 'board';
  /** Projects in the filter. With one, «Cómo va» is its page. */
  pick: string[];
  page: string | null;
  subs: boolean;
  unfold: ReadonlySet<string>;
  /** Folders whose rows are put away. */
  fold: ReadonlySet<string>;
  /** How the Jira block sits on this computer's board. */
  lane: LaneView;
  /** The project whose row is asking for a task. */
  ask: string | null;
  draft: Draft | null;
  /** The folder whose name is being written. `born`: it does not exist yet. */
  naming: { id: string; born: boolean } | null;
  /** Tasks chosen to move together. */
  sel: readonly string[];
  /** The project or the folder in the hand. */
  lift: { kind: 'project' | 'folder'; id: string } | null;
  /** The row or the folder under the hand. */
  over: string | null;
  open: string | null;
  /** Still drawn while the panel closes. */
  panel: string | null;
  q: string;
  old: boolean;
  marks: ReadonlySet<string>;
  rowMarks: ReadonlySet<string>;
  log: Entry[];
  /** When everything was last marked as seen. */
  seenAt: string | null;
  shown: boolean;
  play: { over: Map<string, { status_id: string; position: string }>; at: Entry | null; left: Entry[] } | null;
  slot: Slot | null;
  toast: Toast | null;
  /** The history of a page, and the version in front. */
  time: { doc: string; list: Version[]; i: number } | null;
  /** The history of a task. `text`: with its last change of text open. */
  past: { id: string; text: boolean } | null;
  settings: { tab: SettingsTab; look?: string | undefined } | null;
  /** Search and create, in the middle of the window. */
  center: Center | null;
  /** What the board leaves in view, chosen in Buscar. Never saved: it lasts until removed or the app closes. */
  filter: BoardFilter | null;
  /** A copy is coming in. The board waits behind until he asks to see it. */
  restoring: boolean;
  /** Where the board lives, as the server says it. Who owns it also hears about the other home. */
  home: HomeBlock | null;
  homeInfo: HomeInfo | null;
  owner: boolean;
  /** The new home did not prove it holds this board: the device stays here and tries again. */
  proof: { name: string; trying: boolean } | null;
  /** It just followed the board here: the line says so for some seconds, or until he writes. */
  movedHere: string | null;
  /** «Solo leer»: the move stayed halfway, and he chose to read here instead of the whole screen. */
  halfRead: boolean;
  /** Both homes changed apart: what each one has that the other does not. Only the owner hears it. */
  apart: HomeCompare | null;
  /** The old home closed with changes that came here: the line says so, once. */
  brought: HomeBrought | null;
  /** Vida, his tasks outside work. */
  life: Life;
  /** The shortcut that opens the box from any app, on this computer. Null where there is none, as in a browser. */
  hotkey: HotkeyState | null;
}

/**
 * The panel of search and create. `src`: what it grew from in the bar, and goes back into. `float`: over the other apps,
 * only for creating. `project` and `title` start Crear. `n` counts the openings, so each one starts clean.
 */
export interface Center {
  mode: 'find' | 'make';
  src: 'field' | 'add' | null;
  q: string;
  project?: string | undefined;
  title?: string | undefined;
  float: boolean;
  n: number;
}

/** `text` keeps the board to what says it; the others are the filters of the panel. */
export interface BoardFilter {
  id: 'blocked' | 'launch' | 'late' | 'text';
  name: string;
  q?: string | undefined;
}

/**
 * Vida on this computer. `page`: its whole list is on the screen. `hide`: hidden, to share the screen. `done`: «Hecho»
 * unfolded. `asking`: the task whose row asks what it waits for. `warned`: he already read that agents see Vida.
 */
export interface Life {
  page: boolean;
  hide: boolean;
  done: boolean;
  asking: string | null;
  warned: boolean;
}

export const S: State = {
  me: null,
  spaces: [],
  statuses: [],
  labels: [],
  projects: [],
  tasks: new Map(),
  jira: null,
  seq: 0,
  at: '',
  mode: 'start',
  offline: null,
  hostError: null,
  view: 'home',
  pick: [],
  page: null,
  subs: false,
  unfold: new Set(),
  fold: new Set(),
  lane: { place: 'bottom', height: null, folded: false, full: false },
  ask: null,
  draft: null,
  naming: null,
  sel: [],
  lift: null,
  over: null,
  open: null,
  panel: null,
  q: '',
  old: false,
  marks: new Set(),
  rowMarks: new Set(),
  log: [],
  seenAt: null,
  shown: false,
  play: null,
  slot: null,
  toast: null,
  time: null,
  past: null,
  settings: null,
  center: null,
  filter: null,
  restoring: false,
  home: null,
  homeInfo: null,
  owner: false,
  proof: null,
  movedHere: null,
  halfRead: false,
  apart: null,
  brought: null,
  life: { page: false, hide: false, done: false, asking: null, warned: false },
  hotkey: null,
};

/** Without the server, or while the board is not open here: it can be read, not written. */
/** The home that gives the board stopped hearing from the one that takes it: the move stayed halfway. Only the owner hears it. */
export const halfway = (): boolean => S.owner && S.homeInfo?.state === 'moving' && S.homeInfo.problem === 'unreachable' && !!S.homeInfo.moved_to;

export const reading = (): boolean => !!S.offline || (!!S.home && S.home.state !== 'open');

let version = 0;
const listeners = new Set<() => void>();

export function update(change: () => void): void {
  change();
  version++;
  for (const run of listeners) run();
}

const subscribe = (run: () => void) => {
  listeners.add(run);
  return () => void listeners.delete(run);
};

/** Draws again after every change. What is expensive below is memoized by its own data. */
export const useBoard = (): State => {
  useSyncExternalStore(subscribe, () => version);
  return S;
};

export function putTask(...tasks: Task[]): void {
  const next = new Map(S.tasks);
  for (const task of tasks) if (task.archived_at) next.delete(task.id);
    else next.set(task.id, task);
  S.tasks = next;
}

export const without = <T,>(set: ReadonlySet<T>, ...items: T[]): ReadonlySet<T> => {
  const next = new Set(set);
  for (const item of items) next.delete(item);
  return next;
};

/** The last picture of the board, so the app opens with it and can be read without the server. */
const PICTURE = 'task-board.picture';
const PREFS = 'task-board.view';

/** The box over the other apps (round 7) lives in a window of its own too, hidden until the shortcut. */
export const floating = !!globalThis.location?.hash.startsWith('#float');
/** Windows: the window of the box's confirmation, over the screen. */
export const lining = !!globalThis.location?.hash.startsWith('#float-line');
/** The settings of the app live in a window of their own. It reads the board and keeps nothing of it. The box neither. */
export const alone = !!globalThis.location?.hash.startsWith('#settings=') || floating;

export function savePicture(): void {
  if (alone) return;
  const { me, spaces, statuses, labels, projects, jira, seq, at, seenAt, marks, rowMarks, log } = S;
  try {
    localStorage.setItem(PICTURE, JSON.stringify({ version: APP_VERSION, me, spaces, statuses, labels, projects, jira, seq, at, seenAt, log, marks: [...marks], rowMarks: [...rowMarks], tasks: [...S.tasks.values()] }));
  } catch {
    localStorage.removeItem(PICTURE);
  }
}

/** What the picture fills in, as it is before the app knows anything. */
const UNKNOWN = { me: S.me, spaces: S.spaces, statuses: S.statuses, labels: S.labels, projects: S.projects, jira: S.jira, seq: S.seq, at: S.at, seenAt: S.seenAt, log: S.log, marks: S.marks, rowMarks: S.rowMarks, tasks: S.tasks };

/**
 * Only a picture this same version kept: the board it holds has the shape this version draws. One from another
 * version is dropped, and the first frame waits for the server instead.
 */
export function loadPicture(): boolean {
  try {
    const saved = JSON.parse(localStorage.getItem(PICTURE) ?? 'null');
    if (saved?.version !== APP_VERSION) {
      if (saved) dropPicture();
      return false;
    }
    if (!saved.statuses?.length) return false;
    delete saved.version;
    Object.assign(S, saved, { jira: jiraShape(saved.jira), marks: new Set(saved.marks), rowMarks: new Set(saved.rowMarks), tasks: new Map((saved.tasks as Task[]).map((t) => [t.id, t])) });
    return true;
  } catch {
    return false;
  }
}

/** The picture could not be drawn: the app forgets it and waits for the server, as on a first start. */
export function forgetPicture(): void {
  dropPicture();
  Object.assign(S, UNKNOWN, { mode: 'start' });
}

export const dropPicture = (): void => void (alone || localStorage.removeItem(PICTURE));
export const savePrefs = (): void => localStorage.setItem(PREFS, JSON.stringify({ pick: S.pick, subs: S.subs, fold: [...S.fold] }));
export function loadPrefs(): void {
  try {
    const { pick, subs, fold } = JSON.parse(localStorage.getItem(PREFS) ?? '{}');
    if (Array.isArray(pick)) S.pick = pick.map(String);
    S.subs = subs === true;
    if (Array.isArray(fold)) S.fold = new Set(fold.map(String));
  } catch {
    // Nothing saved that can be read.
  }
  // Before the block had its own place, folding it was one more fold.
  const before = [...S.fold].some((key) => key.startsWith('lane:'));
  S.fold = new Set([...S.fold].filter((key) => !key.startsWith('lane:')));
  const saved = readLane();
  S.lane = saved ?? { ...S.lane, folded: before };
  // What he folded then stays folded once the old fold is gone.
  if (!saved && before) saveLane();
  Object.assign(S.life, readLife());
}

/** Each computer keeps its own: it never goes to the board, to the copies or to other computers. */
const LANE = 'task-board.lane';
function readLane(): LaneView | null {
  try {
    const v = JSON.parse(localStorage.getItem(LANE) ?? 'null');
    if (!v || typeof v !== 'object') return null;
    const height = typeof v.height === 'number' && Number.isFinite(v.height) ? Math.min(Math.max(v.height, 0.05), 0.95) : null;
    return { place: v.place === 'top' ? 'top' : 'bottom', height, folded: v.folded === true, full: v.full === true };
  } catch {
    return null;
  }
}
/** Written when he changes it, never on its own. */
export const saveLane = (): void => {
  const { place, height, folded, full } = S.lane;
  localStorage.setItem(LANE, JSON.stringify({ place, height, folded, full }));
};

/**
 * Vida hidden on this computer, so that a shared screen does not show it. Like the lane, it never goes to the board,
 * to the copies or to other computers. Its reminders follow it: hidden, they stay quiet here.
 */
const LIFE = 'task-board.life';
export interface LifeView {
  hide: boolean;
  /** He already read, under the field, that agents see Vida for now. */
  warned: boolean;
}
export function readLife(): LifeView {
  try {
    const v = JSON.parse(localStorage.getItem(LIFE) ?? 'null');
    const ok = !!v && typeof v === 'object';
    return { hide: ok && v.hide === true, warned: ok && v.warned === true };
  } catch {
    return { hide: false, warned: false };
  }
}
/** Written when he changes it, never on its own. */
export const saveLife = (value: LifeView): void => localStorage.setItem(LIFE, JSON.stringify({ hide: value.hide, warned: value.warned }));
