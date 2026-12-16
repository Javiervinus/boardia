import { ApiError, createClient, newId, UnreachableError, type ApiClient, type BoardEvent, type Follow, type HomeBlock, type JiraState, type Place, type StatusCategory, type Task } from '@task-board/core';
import { CATCH_UP, LIFT } from '@task-board/tokens';
import { QueryClient } from '@tanstack/react-query';
import { commit, type Mover } from './commit.ts';
import { fresh, inboxOf, moves, sentence, statusOf, taskOf } from './derive.ts';
import { isEnlarged } from './editor/enlarge.ts';
import { configureFiles, sizeText } from './files.ts';
import { jiraShape, jiraTasks } from './jira.ts';
import { popupOpen } from './menu.ts';
import { reduced, settle } from './motion.ts';
import { heldCount, sendHeld } from './outbox.ts';
import { platform, type SavedServer } from './platform/index.ts';
import { openSettings } from './settings.ts';
import { alone, dropPicture, floating, halfway, S, savePicture, update, without, type Entry } from './store.ts';
import { s } from './strings/index.ts';
import { configureUploads, setLimits } from './uploads.ts';
import { ago } from './words.ts';

export const details = new QueryClient({ defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY, gcTime: 30 * 60_000, retry: false, refetchOnWindowFocus: false, networkMode: 'always' } } });

let client: ApiClient;
let server: SavedServer;
export const api = (): ApiClient => client;
/** False while the first frame comes from the picture and the server is not known yet. */
export const linked = (): boolean => client !== undefined;
/** Where a whole copy goes in. It is sent by hand to know how much is left. */
export const restoreDoor = () => ({ url: `${server.url}/api/v1/restore`, token: server.token });
export const serverUrl = (): string => server.url;
export const wait = (ms: number): Promise<void> => new Promise((ok) => setTimeout(ok, ms));

// Writing: one command at a time, each with its id and only plain data inside.

type Methods = { [K in keyof ApiClient]: ApiClient[K] extends (...args: infer A) => Promise<infer R> ? { args: A; result: R } : never };
export type Op = Exclude<keyof ApiClient, 'raw' | 'json'>;
export interface Command {
  id: string;
  op: Op;
  args: unknown[];
}
export const command = <K extends Op>(op: K, ...args: Methods[K]['args']): Command => ({ id: newId(), op, args });

let line: Promise<unknown> = Promise.resolve();
let pending = 0;
let writes = 0;
let idle: (() => void)[] = [];
const whenIdle = () => (pending ? new Promise<void>((ok) => idle.push(ok)) : Promise.resolve());

function run(c: Command): Promise<unknown> {
  if (S.movedHere) update(() => (S.movedHere = null));
  pending++;
  writes++;
  const job = line.then(() => {
    if (S.offline) throw new UnreachableError(server.url);
    return (client[c.op] as (...args: unknown[]) => Promise<unknown>)(...c.args);
  });
  line = job.then(
    () => {},
    () => {},
  );
  void line.then(() => {
    if (--pending) return;
    for (const ok of idle) ok();
    idle = [];
  });
  return job;
}
export const send = <K extends Op>(op: K, ...args: Methods[K]['args']): Promise<Methods[K]['result']> => run(command(op, ...args)) as Promise<Methods[K]['result']>;
export const replay = async (commands: Command[]): Promise<void> => {
  for (const c of commands) await run({ ...c, id: newId() });
};

let toastTimer: ReturnType<typeof setTimeout> | undefined;
let toasts = 0;
export function toast(text: string, action?: string, act?: () => void): void {
  clearTimeout(toastTimer);
  update(() => (S.toast = { id: ++toasts, text, action, run: act }));
  toastTimer = setTimeout(hideToast, 5000);
}
export const hideToast = (): void => void (S.toast && update(() => (S.toast = null)));

/** Why it can only be read right now, or empty when it can write. */
export function whyRead(): string {
  const home = S.home && S.home.state !== 'open' ? S.home : null;
  if (!S.offline && !home) return '';
  return S.offline ? s.app.offlineWrite : home!.state === 'moving' ? s.app.movingWrite : home!.state === 'closed' && home!.moved_to ? s.app.closedWrite(home!.moved_to.name) : s.app.waitWrite;
}
/** Without the server, or while the board is not open here, it can only be read. Says why, and is true when it stops what he tried. */
export function denied(): boolean {
  const why = whyRead();
  if (!why) return false;
  if (S.toast?.text !== why) toast(why);
  if (S.offline) wake();
  return true;
}

export const reason = (error: unknown): string =>
  error instanceof UnreachableError ? s.app.offlineWrite : error instanceof ApiError && error.code === 'home_moving' ? s.app.movingWrite : error instanceof ApiError && (error.status < 500 || /^(jira|backup)_/.test(error.code)) ? error.message : s.app.failed;

/** A change that could not be saved goes back to what the server has. */
export function failed(error: unknown): void {
  if (!(error instanceof UnreachableError || error instanceof ApiError)) console.error(error);
  toast(reason(error));
  if (error instanceof UnreachableError && !S.offline) offline();
  else void pull();
}

// Reading: the whole board at once, again after every change.

let inbox: BoardEvent[] = [];
let pulling = false;
let again = false;
export const hands = { drag: false, overCard: false, movedAt: 0 };
const busy = () => hands.drag || popupOpen() || (hands.overCard && performance.now() - hands.movedAt < 500);

/** What arrives while a card is being dragged waits until it lands. */
async function calm(): Promise<void> {
  for (let i = 0; hands.drag || isEnlarged() || S.play || (i < 15 && busy()); i++) await wait(200);
}

/** Only who owns the board has one. */
const jira = (): Promise<JiraState | null> =>
  client.jira().then(jiraShape, (error: unknown) => {
    if (error instanceof ApiError && (error.status === 403 || error.status === 404)) return null;
    throw error;
  });

export async function pull(): Promise<void> {
  again = true;
  if (pulling) return;
  pulling = true;
  try {
    while (again) {
      again = false;
      await whenIdle();
      const before = writes;
      const [spaces, statuses, labels, overview, tasks, linked] = await Promise.all([client.spaces(), client.statuses(), client.labels(), client.overview(), client.tasks({ include_subtasks: true }), jira()]);
      if (inbox.some((e) => e.actor.id !== S.me?.id)) await calm();
      if (pending || before !== writes || hands.drag) {
        again = true;
        await wait(50);
        continue;
      }
      arrive({ spaces, statuses, labels, projects: overview.projects, jira: linked, seq: overview.seq }, [...tasks, ...jiraTasks(linked, statuses)]);
    }
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return disconnect();
    if (error instanceof UnreachableError) offline();
    else throw error;
  } finally {
    pulling = false;
  }
}

const entryOf = (e: BoardEvent): Entry | null => {
  if (!e.task_id) return null;
  const base = { seq: e.seq, at: e.at, by: e.actor.name, task: e.task_id };
  if (e.entity_type === 'comment') return e.op === 'created' ? { ...base, kind: 'note' } : null;
  if (e.entity_type !== 'task') return null;
  if (e.op === 'created') return { ...base, kind: 'made' };
  if (e.op === 'noted') return e.changes.note?.[1] ? { ...base, kind: 'note' } : null;
  const status = e.changes.status as [StatusCategory, StatusCategory] | undefined;
  return e.op === 'moved' && status ? { ...base, kind: 'move', from: status[0], to: status[1], position: String(e.changes.position?.[0] ?? '') } : null;
};
const tells = (e: BoardEvent) => e.actor.id !== S.me?.id && ['task', 'comment', 'document', 'page'].includes(e.entity_type) && !!e.project_id;

/** Dots on what changed, and the list of what others did. */
function note(events: BoardEvent[]): void {
  const marks = new Set(S.marks);
  const rows = new Set(S.rowMarks);
  for (const e of events.filter(tells)) {
    if (e.task_id) {
      marks.add(e.task_id);
      const parent = taskOf(e.task_id)?.parent;
      if (parent) marks.add(parent.id);
    }
    rows.add(e.project_id!);
    const entry = entryOf(e);
    if (entry && !S.log.some((x) => x.seq === entry.seq)) S.log = [...S.log, entry].slice(-200);
  }
  S.marks = marks;
  S.rowMarks = rows;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function arrive(data: Pick<typeof S, 'spaces' | 'statuses' | 'labels' | 'projects' | 'jira' | 'seq'>, list: Task[]): void {
  const events = inbox;
  inbox = [];
  const others = new Map(events.filter((e) => e.actor.id !== S.me?.id && e.task_id).map((e) => [e.task_id!, e.actor.name]));
  const tasks = new Map<string, Task>();
  const movers: Mover[] = [];
  for (const task of list) {
    const old = S.tasks.get(task.id);
    tasks.set(task.id, old && same(old, task) ? old : task);
    if (old && old.status_id !== task.status_id) movers.push({ id: task.id, tag: others.get(task.id), hold: others.has(task.id) ? LIFT.alone + (movers.length * CATCH_UP.gap) / 1000 : 0 });
  }
  const first = S.mode !== 'ready';
  commit(
    () => {
      Object.assign(S, data, { tasks, at: new Date().toISOString(), offline: null, hostError: null, mode: 'ready' });
      S.pick = S.pick.filter((id) => data.projects.some((p) => p.project.id === id && p.project.status !== 'paused'));
      S.sel = S.sel.filter((id) => tasks.has(id));
      note(events);
      if (S.open && !tasks.has(S.open)) S.open = S.panel = null;
    },
    { movers, quick: first || document.hidden || movers.length > 12 },
  );
  for (const e of events) {
    if (e.task_id) void details.invalidateQueries({ queryKey: ['task', e.task_id] });
    if (e.project_id) void details.invalidateQueries({ queryKey: ['project', e.project_id] });
    if (e.entity_type === 'document') void details.invalidateQueries({ queryKey: ['document', e.entity_id] });
    if (e.entity_type === 'comment') void details.invalidateQueries({ queryKey: ['comments'] });
  }
  const last = events.filter(tells).map(entryOf).findLast((x) => x !== null);
  if (last) say(sentence(last));
  savePicture();
  if (heldCount()) void deliver();
}

/** Read aloud. The box has no such line: it says its own. */
export function say(text: string): void {
  const line = document.getElementById('say');
  if (line) line.textContent = text;
}

/** The board answers again: what the box kept on this computer goes now, in the order it was written. */
let delivering = false;
async function deliver(): Promise<void> {
  if (delivering || S.offline) return;
  delivering = true;
  try {
    const sent = await sendHeld({ create: (input) => client.createTask(input), inbox: () => inboxOf()?.project.id });
    if (sent) void pull();
  } finally {
    delivering = false;
  }
}

function offline(): void {
  if (!S.offline) update(() => (S.offline = S.at || new Date().toISOString()));
}

// The live channel.

let channel: AbortController | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;

async function listen(): Promise<void> {
  channel?.abort();
  const mine = (channel = new AbortController());
  let tries = 0;
  heard = S.seq;
  while (!mine.signal.aborted) {
    let alive: ReturnType<typeof setTimeout> | undefined;
    const beat = () => {
      clearTimeout(alive);
      // The server speaks every 25 seconds. After a nap of the computer the old connection can look open.
      alive = setTimeout(() => attempt.abort(), 60_000);
    };
    const attempt = new AbortController();
    const stop = () => attempt.abort();
    mine.signal.addEventListener('abort', stop);
    try {
      beat();
      const response = await fetch(`${server.url}/api/v1/events?since=${heard}`, { headers: { authorization: `Bearer ${server.token}`, accept: 'text/event-stream' }, signal: attempt.signal });
      if (response.status === 401) return disconnect();
      if (!response.ok || !response.body) throw new Error(String(response.status));
      if (tries || S.offline) void pull();
      tries = 0;
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      for (let text = ''; ; ) {
        const { value, done } = await reader.read();
        if (done) break;
        beat();
        text += value;
        const parts = text.split('\n\n');
        text = parts.pop()!;
        for (const part of parts) receive(part);
      }
    } catch {
      // Tries again below.
    }
    clearTimeout(alive);
    mine.signal.removeEventListener('abort', stop);
    if (mine.signal.aborted) return;
    if (tries++) offline();
    await Promise.race([wait([300, 1000, 2000, 5000, 10_000][Math.min(tries, 4)]!), new Promise<void>((ok) => (wake = ok))]);
  }
}
let wake = () => {};
let heard = 0;

/** What the settings show does not wait for the board. */
function aside({ entity_type: type }: BoardEvent): void {
  if (type === 'token') void details.invalidateQueries({ queryKey: ['tokens'] });
  if (type === 'connection') void details.invalidateQueries({ queryKey: ['jira'] });
  if (type === 'attachment') void details.invalidateQueries({ queryKey: ['storage'] });
  if (type === 'space' || type === 'project') for (const key of ['shelf', 'keys']) void details.invalidateQueries({ queryKey: [key] });
  if (type !== 'instance') return;
  void details.invalidateQueries({ queryKey: ['me'] });
  void client.me().then((me) => setLimits(me.limits), () => {});
}

function receive(part: string): void {
  const kind = /^event: ?(.*)$/m.exec(part)?.[1];
  if (kind === 'change') {
    const event = JSON.parse(/^data: ?(.*)$/m.exec(part)![1]!) as BoardEvent;
    if (event.seq <= heard) return;
    heard = event.seq;
    inbox.push(event);
    aside(event);
  } else if (kind === 'ready' || kind === 'reset' || kind === 'home') {
    const data = JSON.parse(/^data: ?(.*)$/m.exec(part)![1]!) as { home?: HomeBlock } & HomeBlock;
    void hear(kind === 'home' ? data : data.home);
    if (kind !== 'reset') return;
    void details.invalidateQueries();
  } else return;
  clearTimeout(timer);
  timer = setTimeout(() => void pull(), 30);
}

/** Asks Jira now. What changed there comes by the live channel, like everything else. */
export async function readJira(): Promise<void> {
  if (!S.jira || S.offline) return;
  const now = await client.readJira().catch(() => null);
  if (now && S.jira) update(() => (S.jira = { ...S.jira!, read_at: now.read_at, error: now.error }));
}

export function retry(): void {
  if (!S.hostError || !platform.host) {
    wake();
    return void pull();
  }
  platform.host.wake().then(
    () => {
      wake();
      void pull();
    },
    (x: unknown) => update(() => (S.hostError = x instanceof Error ? x.message : String(x))),
  );
}

/** What others did since everything was last marked as seen. */
async function news(): Promise<void> {
  const marks = await client.readMarks();
  const board = marks.find((m) => m.entity_type === 'board');
  if (!board) {
    await client.setReadMark({ entity_type: 'board', seq: S.seq });
    return update(() => Object.assign(S, { log: [], marks: new Set(), rowMarks: new Set(), seenAt: new Date().toISOString() }));
  }
  const seq = (type: string, id: string | null) => marks.find((m) => m.entity_type === type && m.entity_id === id)?.seq ?? 0;
  const events = (await client.history({ since: board.seq, limit: 200 })).reverse().filter(tells);
  commit(() => {
    S.seenAt = board.at;
    S.log = events.flatMap((e) => entryOf(e) ?? []);
    S.marks = new Set();
    S.rowMarks = new Set();
    note(events.filter((e) => e.seq > Math.max(seq('project', e.project_id), seq('task', e.task_id))));
    S.log = [...S.log].sort((a, b) => a.seq - b.seq);
  });
  savePicture();
}

const TOLD = 'task-board.full';
/** The files went over the size he chose. It is said once for each size. */
async function full(size: number): Promise<void> {
  const { warning, bytes } = await client.storage();
  if (!warning) return localStorage.removeItem(TOLD);
  if (localStorage.getItem(TOLD) === String(size)) return;
  localStorage.setItem(TOLD, String(size));
  toast(s.disk.full(sizeText(bytes)), s.disk.see, () => openSettings('disk'));
}

// Following the board to another computer.

const PLACE = 'task-board.place';
const FOLLOW = 'task-board.follow';
const MOVED = 'task-board.moved';
const keptPlace = (): Partial<Omit<Place, 'url'>> => {
  try {
    return JSON.parse(localStorage.getItem(PLACE) ?? '{}');
  } catch {
    return {};
  }
};
const keepPlace = ({ instance_id, home_id, term }: Pick<Place, 'instance_id' | 'home_id' | 'term'>) => localStorage.setItem(PLACE, JSON.stringify({ instance_id, home_id, term }));
const origin = (url: string) => new URL(url).origin;
/** The page may only speak to the address it knows: before it proves a new one, it opens again allowing it. The server of a closed home allows the new one in its pages. */
export const nextAddress = (): string | null => sessionStorage.getItem(FOLLOW);

function follow(): Follow {
  return {
    known: keptPlace(),
    allow(url) {
      if (origin(url) === origin(server.url) || origin(url) === nextAddress()) return true;
      sessionStorage.setItem(FOLLOW, origin(url));
      platform.restart();
      return false;
    },
    learned: keepPlace,
    failed(url) {
      update(() => (S.proof = { name: S.home?.moved_to?.name || new URL(url).hostname, trying: false }));
      proveLater();
    },
    async moved(place) {
      keepPlace(place);
      sessionStorage.setItem(MOVED, '1');
      sessionStorage.removeItem(FOLLOW);
      channel?.abort();
      // A browser keeps the key per site: it goes to the new one after the mark, which never reaches a server.
      if (!platform.app) {
        location.replace(`${place.url}/#key=${encodeURIComponent(server.token)}&i=${encodeURIComponent(place.instance_id ?? '')}`);
        // The page is leaving: nothing more is asked from here.
        return new Promise<void>(() => {});
      }
      await platform.secureStore.write({ url: place.url, token: server.token });
      dropPicture();
      platform.restart();
    },
  };
}

/** What the own home says in the live channel. Another home at the same address is another board: everything loads again. */
async function hear(block: HomeBlock | undefined): Promise<void> {
  if (block) homeSaid(block);
  const before = client.place().home_id;
  if (await client.heard(block).catch(() => false)) return;
  const now = client.place().home_id;
  if (before && now !== before && !S.restoring) void startOver();
}

/** A browser that followed the board arrives with its key after the mark. It stays only if this is the same board. */
export async function arrived(url: string, key: string, instance: string): Promise<boolean> {
  try {
    const me = await createClient({ url, token: key }).me();
    if (!instance || me.instance_id !== instance) return false;
    await platform.secureStore.write({ url, token: key });
    keepPlace({ instance_id: me.instance_id, home_id: me.home.home_id, term: me.home.term });
    sessionStorage.setItem(MOVED, '1');
    return true;
  } catch {
    return false;
  }
}

export async function connect(saved: SavedServer): Promise<void> {
  server = { ...saved, url: saved.url.replace(/\/+$/, '') };
  client = createClient({ url: server.url, token: server.token, follow: follow() });
  configureFiles(client, server.url);
  configureUploads(server);
  // Always draws again: what waits for the server can ask now.
  update(() => S.mode !== 'ready' && (S.mode = 'loading'));
  try {
    const me = await client.me();
    if (sessionStorage.getItem(MOVED)) {
      sessionStorage.removeItem(MOVED);
      arrivedHere(me.home.name);
    }
    S.me = me.actor;
    S.owner = me.owner;
    homeSaid(me.home);
    setLimits(me.limits);
    if (!S.seq) S.seq = me.seq;
    await pull();
    await news();
    if (!alone) void full(me.limits.storageWarning);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return disconnect();
    offline();
  }
  if (S.view === 'board') void catchUp();
  void listen();
}

/** What the home says about itself. Who owns the board hears more: whether the other home still answers. */
function homeSaid(block: HomeBlock): void {
  update(() => {
    S.home = block;
    if (block.state !== 'closed') S.proof = null;
  });
  if (!S.owner) return;
  void lookHome();
  void details.invalidateQueries({ queryKey: ['home'] });
}

const LOOK_AGAIN = 30_000;
const BROUGHT = 'tb.brought';
const BROUGHT_MS = 7 * 24 * 60 * 60_000;
let looking: ReturnType<typeof setTimeout> | undefined;
/** The other home answers or not without a word to this one: while it is looked for, it asks again from time to time. */
async function lookHome(): Promise<void> {
  clearTimeout(looking);
  const info = await client.home().catch(() => null);
  const apart = info?.state === 'open' && info.problem === 'diverged' ? await client.homeChanges().catch(() => null) : null;
  update(() => {
    S.homeInfo = info;
    S.apart = apart;
    // «Solo leer» lasts while the move stays halfway.
    if (!halfway()) S.halfRead = false;
    const came = info?.brought;
    // What came when the old one closed is told once, in the first window that hears it, and not days later.
    if (came && localStorage.getItem(BROUGHT) !== came.at && Date.now() - Date.parse(came.at) < BROUGHT_MS) {
      localStorage.setItem(BROUGHT, came.at);
      S.brought = came;
    }
  });
  if (info?.searching || S.home?.state === 'moving') looking = setTimeout(() => void lookHome(), LOOK_AGAIN);
}

/** The new home did not prove itself. The client rests before trying again; this asks it again after that. */
let proving: ReturnType<typeof setTimeout> | undefined;
function proveLater(): void {
  clearTimeout(proving);
  proving = setTimeout(() => {
    if (!S.proof || !S.home) return;
    void hear(S.home);
    proveLater();
  }, LOOK_AGAIN);
}

/** «Volver a usar <name>», when the move stayed halfway: this home opens again, and the other one is looked for. */
export async function reopenHere(): Promise<void> {
  try {
    homeSaid((await client.takeOver()).home);
    toast(s.move.backHere(S.home?.name ?? ''));
  } catch (error) {
    toast(reason(error));
  }
  await lookHome();
}

/** «Intentar otra vez»: now, without waiting for the rest. */
export function proveAgain(): void {
  const to = S.home?.moved_to?.url;
  if (!to || !S.proof) return;
  update(() => (S.proof = { ...S.proof!, trying: true }));
  client.moveTo(to).catch(() => update(() => S.proof && (S.proof = { ...S.proof, trying: false })));
}

const LINK = 'task-board.link';
/** How long a link waits for the board to answer before it gives up, in half seconds. */
const LINK_TRIES = 60;

/**
 * A `tablero://move` link, from «Traerlo» on the new home: this device goes there when it is the same board. The page may
 * open again to allow the new address, so the link waits for it in this window.
 */
export async function openLink(): Promise<void> {
  const text = (await platform.takeLink?.().catch(() => null)) || sessionStorage.getItem(LINK);
  sessionStorage.removeItem(LINK);
  if (!text) return;
  let to: string;
  let board: string;
  try {
    const link = new URL(text);
    if (link.protocol !== 'tablero:' || link.host !== 'move') return;
    const u = link.searchParams.get('u') ?? '';
    to = new URL(/^https?:\/\//i.test(u) ? u : `https://${u}`).href.replace(/\/$/, '');
    board = link.searchParams.get('i') ?? '';
  } catch {
    return;
  }
  let mine: string | undefined;
  for (let i = 0; i < LINK_TRIES && !mine; i++) {
    mine = client ? await client.me().then((x) => x.instance_id, () => undefined) : undefined;
    if (!mine) await wait(500);
  }
  if (!mine) return;
  if (board !== mine) return toast(s.far.otherBoard);
  if (origin(to) === origin(server.url)) return toast(s.far.already);
  if (origin(to) !== nextAddress()) sessionStorage.setItem(LINK, text);
  await client.moveTo(to).catch(() => {});
}

const MOVED_LINE = 8_000;
/** It followed the board: the line says so until he writes, or for some seconds. */
function arrivedHere(name: string): void {
  update(() => (S.movedHere = name));
  setTimeout(() => S.movedHere === name && update(() => (S.movedHere = null)), MOVED_LINE);
}

/** The server has another board now, and this device is still in it. */
export function startOver(): Promise<void> {
  Object.assign(S, { seq: 0, seenAt: null, log: [], marks: new Set(), rowMarks: new Set(), pick: [], open: null });
  details.clear();
  return connect(server);
}

/** This device was taken out. Its key waits for the undo of who did it before it is erased. */
export function disconnect(): void {
  const lost = server;
  channel?.abort();
  dropPicture();
  details.clear();
  // The box stays hidden: the board window asks for the new key.
  if (alone && !floating) platform.window.close();
  update(() => Object.assign(S, { mode: 'connect', settings: null }));
  setTimeout(async () => {
    if (server !== lost || S.mode !== 'connect') return;
    try {
      await client.me();
      return void connect(lost);
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 401)) return;
    }
    if ((await platform.secureStore.read())?.token === lost.token) await platform.secureStore.write(null);
  }, GRACE);
}
const GRACE = 12_000;

// It opens already up to date. The first time the board is looked at, the cards that moved go from where they were left to where they are.

export async function catchUp(): Promise<void> {
  const left = moves();
  S.shown = true;
  if (S.play || !left.length || reduced() || S.mode !== 'ready') return;
  const over = new Map<string, { status_id: string; position: string }>();
  for (const e of [...left].reverse()) over.set(e.task, { status_id: statusOf(e.from!)?.id ?? taskOf(e.task)!.status_id, position: e.position || taskOf(e.task)!.position });
  const run = { over, at: null as Entry | null, left: [...left] };
  const on = () => S.play === run;
  settle();
  update(() => (S.play = run));
  await wait(CATCH_UP.lead);
  while (run.left.length && on()) {
    const e = run.left.shift()!;
    const next = run.left.find((x) => x.task === e.task);
    commit(
      () => {
        run.at = e;
        if (next) run.over.set(e.task, { status_id: statusOf(e.to!)!.id, position: next.position ?? '' });
        else run.over.delete(e.task);
      },
      { movers: [{ id: e.task, tag: s.left.by(e.by, ago(e.at)), hold: LIFT.series }] },
    );
    await wait(CATCH_UP.gap);
    while (hands.drag) await wait(60);
  }
  if (!on()) return;
  await wait(CATCH_UP.end);
  if (on()) update(() => (S.play = null));
}

export function skip(): void {
  if (!S.play) return;
  settle();
  commit(() => (S.play = null), { quick: true });
}

export function markSeen(id?: string): void {
  if (id ? !S.marks.has(id) : !fresh()) return;
  commit(() => {
    if (!id) {
      S.marks = new Set();
      S.rowMarks = new Set();
      S.seenAt = new Date().toISOString();
      return;
    }
    S.marks = without(S.marks, id);
    const project = taskOf(id)?.project_id;
    if (project && ![...S.marks].some((x) => taskOf(x)?.project_id === project)) S.rowMarks = without(S.rowMarks, project);
  });
  if (!S.offline) void client.setReadMark(id ? { entity_type: 'task', entity_id: id, seq: S.seq } : { entity_type: 'board', seq: S.seq }).catch(() => {});
  savePicture();
}

/** Going into a project is having seen it. */
export function markProject(id: string): void {
  if (!S.rowMarks.has(id)) return;
  update(() => {
    S.rowMarks = without(S.rowMarks, id);
    S.marks = new Set([...S.marks].filter((x) => taskOf(x)?.project_id !== id));
  });
  if (!S.offline) void client.setReadMark({ entity_type: 'project', entity_id: id, seq: S.seq }).catch(() => {});
  savePicture();
}

