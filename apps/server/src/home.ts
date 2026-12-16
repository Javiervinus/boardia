import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { closeSync, createReadStream, createWriteStream, existsSync, mkdirSync, openSync, readFileSync, readSync, renameSync, rmSync, statSync } from 'node:fs';
import { hostname } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { BoardError, homeAddress, isLocalAddress, newId, proofText, schemas, t, type AddressReason, type Fingerprint, type HistoryPoint, type HomeBlock, type HomeBrought, type HomeChanges, type HomeChoice, type HomeCompare, type HomeInfo, type HomeSide, type HomePeer, type HomeProblem, type HomeProof, type HomeState, type Input, type MovedTo, type TakeOver } from '@task-board/core';
import * as db from '@task-board/db';
import type { Context, Hono } from 'hono';
import { replaceJson, type DataFolder } from './config.ts';
import { reaches, Tailscale, TailscaleProblem, type Tailnet } from './tailscale.ts';

/**
 * Which computer has the board that takes changes. It lives next to the database and never travels in a copy,
 * so a copy opened somewhere else is a new home, and the term tells which of two homes is the newer one.
 */
export interface HomeFile {
  v: 1;
  home_id: string;
  name: string;
  term: number;
  state: HomeState;
  url: string | null;
  /** The last change it had when it took the board. Both homes have it alike. */
  base: HistoryPoint | null;
  peer: HomePeer | null;
  /** A move halfway: who takes from whom, and with which term. */
  pending: { home_id: string; term: number; at: string; role: 'giving' | 'taking' } | null;
  moved_to: MovedTo | null;
  /** Opened without the other one: it looks for it until it closes. */
  searching: boolean;
  problem: HomeProblem | null;
  /** What the other home had when it closed, and came here with nothing to choose. */
  brought: HomeBrought | null;
  /** The file this home wrote with its board when the owner kept the other one. */
  aside: string | null;
  /** When this home last opened after another one had the board. Who proved itself here after that arrived. */
  since: string | null;
  /** The keys that proved themselves here since then, and when. */
  arrived: Record<string, string>;
}

/** What a copy says about the home it came from. Older copies say nothing. */
export interface CopyOrigin {
  home?: { home_id: string; name: string; term: number; url: string | null } | undefined;
  tip?: HistoryPoint | undefined;
}

export const HOME_TICK_MS = 30_000;
/** How often the home calls itself at its address, so the icon by the clock tells the truth. */
const LOOK_MS = 10 * 60_000;
const ASK_MS = 10_000;
/** How long the home that gives waits for a silent taker before it says the move stayed halfway. */
export const HALF_MS = 2 * 60_000;
const FETCH_MS = 60 * 60_000;
const MOVE_SECONDS = 300;
const RETRY_SECONDS = 5;
const SHA = /^[0-9a-f]{64}$/;

const fresh = (): HomeFile => ({ v: 1, home_id: newId(), name: hostname(), term: 1, state: 'open', url: null, base: null, peer: null, pending: null, moved_to: null, searching: false, problem: null, brought: null, aside: null, since: null, arrived: {} });

/** A board from before the move had no file: it is the one that takes changes, with the first term. */
export function readHome(folder: DataFolder): HomeFile {
  if (existsSync(folder.home)) return { ...fresh(), ...(JSON.parse(readFileSync(folder.home, 'utf8')) as Partial<HomeFile>) };
  const home = fresh();
  replaceJson(folder.home, home);
  return home;
}

/** A restored board is a new home that only reads, until its owner takes it. `linked`: the copy brought the key to talk to the other one. */
export function arrivingHome(folder: DataFolder, origin: CopyOrigin, linked: boolean, url: string | null = null): HomeFile {
  const from = origin.home;
  const tip = origin.tip ?? null;
  const home: HomeFile = {
    ...fresh(),
    url,
    term: from?.term ?? 1,
    state: 'arriving',
    base: tip,
    peer: from ? { home_id: from.home_id, name: from.name, url: from.url, term: from.term, state: 'unknown', seen_at: null, common: tip } : null,
    problem: from && !linked ? 'no_link' : null,
  };
  replaceJson(folder.home, home);
  return home;
}

const sha256 = (text: string | Buffer): string => createHash('sha256').update(text).digest('hex');
const moveKey = (linkKey: string): Buffer => createHmac('sha256', linkKey).update('tb-move-v1').digest();
const moveMac = (linkKey: string, method: string, path: string, time: string, body: string): string =>
  createHmac('sha256', moveKey(linkKey)).update(`${method}\n${path}\n${time}\n${sha256(body)}`).digest('hex');

/** Only a home that opened a closed copy of this board knows the link key, and with it it signs each request. */
export function signMove(linkKey: string, homeId: string, method: string, path: string, body: string, now = Date.now()): string {
  const time = String(Math.floor(now / 1000));
  return `TB-Move ${homeId}.${time}.${moveMac(linkKey, method, path, time, body)}`;
}

export function checkMove(linkKey: string, header: string | undefined, method: string, path: string, body: string, now = Date.now()): string {
  const [, homeId, time, mac] = /^TB-Move ([^.\s]+)\.(\d{1,12})\.([0-9a-f]{64})$/.exec(header ?? '') ?? [];
  if (!homeId || !time || !mac) throw new BoardError('home_peer');
  if (Math.abs(now / 1000 - Number(time)) > MOVE_SECONDS) throw new BoardError('home_peer');
  const expected = Buffer.from(moveMac(linkKey, method, path, time, body), 'hex');
  if (!timingSafeEqual(expected, Buffer.from(mac, 'hex'))) throw new BoardError('home_peer');
  return homeId;
}

type Self = { home_id: string; name: string; url: string | null; term: number; state: HomeState };
type HelloAnswer = Self & { tip: HistoryPoint; moved_to: MovedTo | null; known: boolean; taking_from: string | null };
type FreezeAnswer = Self & { tip: HistoryPoint; fingerprint: Fingerprint };

export interface HomeParts {
  folder: DataFolder;
  store: () => db.Store;
  linkKey: () => string;
  /** Puts a database brought from the other home in the place of this one, keeping the keys of the devices of this one. */
  swap: (file: string) => Promise<void>;
  /** Writes the whole board in a file closed with the passphrase, and says where. */
  aside: (passphrase: string, label: string) => Promise<string>;
  send?: typeof fetch;
  now?: () => number;
  /** The Tailscale of this computer. Tests give one that is not there, or a pretend one. */
  tailscale?: Tailscale;
}

/** What `take-over` and the search learn about a step that did not go on. */
class Stop extends Error {
  readonly result: 'stale' | 'diverged' | 'no_link';
  constructor(result: 'stale' | 'diverged' | 'no_link') {
    super(result);
    this.result = result;
  }
}

export class Home {
  #file: HomeFile;
  readonly #parts: HomeParts;
  readonly #listeners = new Set<(home: HomeBlock) => void>();
  #queue: Promise<unknown> = Promise.resolve();
  #timer: NodeJS.Timeout | null = null;
  /** Answers the echo, so an address can be checked to reach this same server. Changes with each start. */
  readonly #echo = randomBytes(32);
  /** The other home was frozen in this step. */
  #frozen = false;
  /** Where this server listens, known after it starts. */
  #port = 0;
  /** Whether the address answered the last time; `null` before the first try. */
  #visible: boolean | null = null;
  #looking: NodeJS.Timeout | null = null;

  constructor(parts: HomeParts) {
    this.#parts = parts;
    this.#file = readHome(parts.folder);
  }

  get value(): Readonly<HomeFile> {
    return this.#file;
  }
  get isOpen(): boolean {
    return this.#file.state === 'open';
  }

  block(): HomeBlock {
    const { home_id, name, term, state, url, moved_to, pending, peer } = this.#file;
    // While it gives the board, who takes it: its name, with no address to follow yet.
    const going = state === 'moving' && pending && peer?.home_id === pending.home_id ? { home_id: pending.home_id, term: pending.term, name: peer.name, url: null } : null;
    return { home_id, name, term, state, url, moved_to: moved_to ?? going };
  }
  info(): HomeInfo {
    const { peer, searching, problem, url, brought, since, arrived } = this.#file;
    return { ...this.block(), peer, searching, problem, brought, since, arrived: Object.keys(arrived), visible: Boolean(url && !isLocalAddress(url) && this.#visible !== false) };
  }
  #self(): Self {
    const { home_id, name, url, term, state } = this.#file;
    return { home_id, name, url, term, state };
  }

  onChange(listener: (home: HomeBlock) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** What the devices hear about: the block, and for the owner whether the other home is still looked for. */
  #heard = (): string => JSON.stringify({ ...this.block(), searching: this.#file.searching, problem: this.#file.problem, brought: this.#file.brought });
  #save(patch: Partial<HomeFile>): void {
    const before = this.#heard();
    // Opening after another home had it: every device has to come here, again.
    const opened = patch.state === 'open' && this.#file.state !== 'open';
    this.#file = { ...this.#file, ...patch, ...(opened && { since: new Date().toISOString(), arrived: {} }) };
    replaceJson(this.#parts.folder.home, this.#file);
    if (this.#heard() !== before) for (const listener of this.#listeners) listener(this.block());
  }

  /** After a restore writes a new file. A computer that the board left, and now takes it back, keeps its own address. */
  arrive(origin: CopyOrigin, linked: boolean): void {
    this.#file = arrivingHome(this.#parts.folder, origin, linked, this.#file.state === 'closed' ? this.#file.url : null);
    for (const listener of this.#listeners) listener(this.block());
  }

  /** The one door of every change made with a key. */
  error(): BoardError {
    const { state, moved_to, peer } = this.#file;
    const name = moved_to?.name || peer?.name || '';
    return new BoardError(`home_${state as Exclude<HomeState, 'open'>}`, { name }, { home: this.block() });
  }
  guard = (): void => {
    if (!this.isOpen) throw this.error();
  };

  /** One step at a time: two moves at once could both take the board. */
  #alone<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#queue.then(work);
    this.#queue = next.catch(() => {});
    return next;
  }

  start(port: number): void {
    this.#port = port;
    this.#timer = setInterval(() => void this.tick(), HOME_TICK_MS);
    this.#timer.unref();
    this.#looking = setInterval(() => void this.look(), LOOK_MS);
    this.#looking.unref();
    void this.tick();
    void this.look();
  }
  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    if (this.#looking) clearInterval(this.#looking);
  }
  idle = (): Promise<unknown> => this.#queue;

  /** Every 30 seconds: the one that gives asks whether the other one opened, and the one that opened alone looks for the old one. */
  tick(): Promise<void> {
    return this.#alone(async () => {
      try {
        if (this.#file.state === 'moving' && this.#file.pending?.role === 'giving') await this.#askTaker();
        else if (this.#file.state === 'open' && this.#file.searching) await this.#meet();
      } catch (error) {
        // A stop is an answer, and it is saved: the owner chooses. Nothing went wrong.
        if (error instanceof Stop) return;
        if (!(error instanceof BoardError) || error.code !== 'home_unreachable') console.error(error);
      }
    });
  }

  // ---- Between homes -------------------------------------------------------------------------------------------

  async #ask<T>(url: string, method: 'GET' | 'POST', path: string, body?: object, timeoutMs = ASK_MS): Promise<T> {
    const response = await this.#request(url, method, path, body, timeoutMs);
    return (await response.json()) as T;
  }

  async #request(url: string, method: 'GET' | 'POST', path: string, body?: object, timeoutMs = ASK_MS, headers: Record<string, string> = {}): Promise<Response> {
    const text = body ? JSON.stringify(body) : '';
    const full = `/api/v1/home/peer/${path}`;
    let response: Response;
    try {
      response = await (this.#parts.send ?? fetch)(`${url}${full}`, {
        method,
        headers: { authorization: signMove(this.#parts.linkKey(), this.#file.home_id, method, full, text), ...(body && { 'content-type': 'application/json' }), ...headers },
        ...(body && { body: text }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new BoardError('home_unreachable', { name: this.#peerName(url) });
    }
    if (response.ok) return response;
    const problem = (await response.json().catch(() => null)) as { error?: { code?: string; details?: unknown } } | null;
    const code = problem?.error?.code;
    if (code === 'home_peer') throw new Stop('no_link');
    if (code === 'home_stale' || code === 'home_closed') throw new Stop('stale');
    if (code === 'home_moving' || code === 'home_arriving' || code === 'home_conflict') throw new BoardError(code, { name: this.#peerName(url) }, problem?.error?.details);
    throw new BoardError('home_unreachable', { name: this.#peerName(url) });
  }

  #peerName = (url: string): string => (this.#file.peer?.url === url && this.#file.peer.name) || this.#file.moved_to?.name || new URL(url).hostname;

  #hello(url: string): Promise<HelloAnswer> {
    const store = this.#parts.store();
    // An open home asks about the point it started from; the changes it made after that are its own.
    const { state, base } = this.#file;
    const tip = state === 'open' && base ? base : store.read(store.system, (x) => db.tip(x, true));
    const taking = this.#file.pending?.role === 'taking' ? this.#file.pending.home_id : null;
    return this.#ask<HelloAnswer>(url, 'POST', 'hello', { ...this.#self(), tip, taking_from: taking } satisfies Input<'peerHello'>);
  }

  #learn(other: Self, patch: Partial<HomePeer> = {}): HomePeer {
    const before = this.#file.peer?.home_id === other.home_id ? this.#file.peer : null;
    return { home_id: other.home_id, name: other.name, url: other.url ?? before?.url ?? null, term: other.term, state: other.state, seen_at: new Date().toISOString(), common: before?.common ?? this.#file.base, ...patch };
  }

  /** The giving side: did the other one open with what it took? */
  async #askTaker(): Promise<void> {
    const pending = this.#file.pending!;
    const url = this.#file.peer?.home_id === pending.home_id ? this.#file.peer.url : null;
    if (!url) return;
    let other: HelloAnswer;
    try {
      other = await this.#hello(url);
    } catch (error) {
      // Silent for a while: the move stayed halfway. It goes on by itself if the other answers first.
      const late = Date.now() - Date.parse(pending.at) >= HALF_MS;
      if (late && error instanceof BoardError && error.code === 'home_unreachable' && !this.#file.problem) this.#save({ problem: 'unreachable' });
      throw error;
    }
    if (other.home_id !== pending.home_id) return;
    if (this.#file.problem === 'unreachable') this.#save({ problem: null });
    if (other.state === 'open' && other.term >= pending.term) {
      this.#save({ state: 'closed', pending: null, moved_to: { home_id: other.home_id, term: other.term, name: other.name, url: other.url }, peer: this.#learn(other), problem: null });
    } else if (other.taking_from !== this.#file.home_id) {
      // It answered and is not taking from here: it gave up, or lost what it had. This one goes on.
      this.#save({ state: 'open', pending: null, problem: null, peer: this.#learn(other) });
    }
  }

  /** The new side, opened alone: the old one came back. */
  async #meet(): Promise<void> {
    const peer = this.#file.peer;
    if (!peer?.url) return;
    let other: HelloAnswer;
    try {
      other = await this.#hello(peer.url);
    } catch (error) {
      if (error instanceof Stop) return this.#save({ searching: false, problem: error.result });
      if (error instanceof BoardError && error.code === 'home_unreachable') this.#save({ problem: 'unreachable' });
      throw error;
    }
    if (other.home_id === this.#file.home_id) return this.#save({ searching: false, problem: null });
    if (other.state === 'closed') {
      if (other.moved_to?.home_id === this.#file.home_id) {
        if (other.moved_to.url !== this.#file.url) await this.#done(peer.url);
        return this.#save({ searching: false, problem: null, peer: this.#learn(other) });
      }
      return this.#outdated(other);
    }
    if (other.term >= this.#file.term) return this.#outdated(other);
    if (!other.known) return this.#save({ searching: false, problem: 'diverged', peer: this.#learn(other) });
    await this.#takeFrom(peer.url, this.#file.term, other);
  }

  /** Another home is newer than this one. Without changes of its own this one follows it; with changes, the owner chooses. */
  #outdated(other: HelloAnswer): void {
    const store = this.#parts.store();
    const mine = store.read(store.system, (x) => db.changesSince(x, this.#file.base?.seq ?? 0).total);
    const there = other.moved_to ?? { home_id: other.home_id, term: other.term, name: other.name, url: other.url };
    if (!mine) return this.#save({ state: 'closed', searching: false, moved_to: there, problem: 'stale', peer: this.#learn(other) });
    this.#save({ state: 'conflict', searching: false, problem: 'diverged', peer: this.#learn(other) });
  }

  /**
   * Freezes the other home and takes what it has. When this one already took changes, the other one closes only when all of its
   * own are repeatable; otherwise both stay apart and the owner chooses.
   */
  async #takeFrom(url: string, term: number, hello: HelloAnswer): Promise<number> {
    const opened = this.#file.state === 'open';
    this.#save({ pending: { home_id: hello.home_id, term, at: new Date().toISOString(), role: 'taking' } });
    const frozen = await this.#ask<FreezeAnswer>(url, 'POST', 'freeze', this.#asking(term));
    // From here the other one does not take changes: a cut leaves this one waiting to try again, never opening without them.
    this.#frozen = true;
    const store = this.#parts.store();
    const same = (a: HistoryPoint | null, b: HistoryPoint | null) => a?.seq === b?.seq && a?.event_id === b?.event_id;
    const common = opened ? this.#file.base : store.read(store.system, (x) => db.tip(x, true));
    const mine = opened ? store.read(store.system, (x) => db.changesSince(x, this.#file.base?.seq ?? 0).total) : 0;
    let came: HomeChanges | null = null;
    if (opened && same(frozen.tip, common)) {
      // Nothing changed there after the copy.
    } else if (!mine) {
      if (common && hello.known && !same(frozen.tip, common)) came = await this.#ask<HomeChanges>(url, 'GET', `changes?after=${common.seq}`);
      await this.#bring(url, frozen);
      this.#save({ state: 'open', term, base: frozen.tip, pending: null, problem: null, searching: true, moved_to: null, peer: this.#learn(frozen, { state: 'moving', common: frozen.tip }) });
    } else {
      const theirs = await this.#ask<HomeChanges>(url, 'GET', `changes?after=${common?.seq ?? 0}`);
      if (theirs.total !== theirs.repeatable) {
        await this.#ask(url, 'POST', 'conflict', this.#asking(term) satisfies Input<'peerDone'>);
        this.#save({ pending: null, searching: false, problem: 'diverged', peer: this.#learn(frozen, { state: 'conflict' }) });
        throw new Stop('diverged');
      }
      this.#again(theirs);
      came = theirs;
    }
    this.#save({ pending: null, state: 'open', term: Math.max(term, this.#file.term) });
    await this.#done(url);
    // Opened alone before: the line tells what came when the old one closed.
    const brought = came?.total ? { name: frozen.name, total: came.total, commits: came.repeatable, at: new Date().toISOString() } : null;
    this.#save({ searching: false, problem: null, peer: this.#learn(frozen, { state: 'closed' }), ...(opened && brought && { brought }) });
    return came?.total ?? 0;
  }

  /** Commits the collector would send again in its next pass. They go in through the same door as the collector's. */
  #again(theirs: HomeChanges): void {
    const store = this.#parts.store();
    for (const body of theirs.commits) store.write(store.system, null, (x) => (db.repoHere(x, body.repo_id) ? db.addCommits(x, schemas.commits.parse(body)) : null));
  }

  /** Who asks, with the term it asks for. */
  #asking(term: number): Input<'peerFreeze'> {
    const { home_id, name, url } = this.#file;
    return { home_id, name, url, term };
  }

  async #done(url: string): Promise<void> {
    await this.#ask(url, 'POST', 'done', this.#asking(this.#file.term) satisfies Input<'peerDone'>);
  }

  /** The final database and the attachments it is missing, checked before anything changes here. */
  async #bring(url: string, frozen: FreezeAnswer): Promise<void> {
    const incoming = join(this.#parts.folder.root, 'incoming');
    mkdirSync(incoming, { recursive: true, mode: 0o700 });
    const list = await this.#ask<{ sha256: string; size: number }[]>(url, 'GET', 'blobs');
    for (const { sha256: sha, size } of list) {
      if (!SHA.test(sha) || existsSync(this.#parts.folder.blob(sha))) continue;
      const part = join(incoming, `${sha}.part`);
      const have = existsSync(part) ? statSync(part).size : 0;
      // A cut between the last byte and the check leaves it whole: nothing more to ask.
      if (have < size || !size) await this.#download(url, `blobs/${sha}`, part, have);
      if (sha256File(part) !== sha) {
        rmSync(part, { force: true });
        throw new BoardError('backup_damaged', { what: sha });
      }
      mkdirSync(dirname(this.#parts.folder.blob(sha)), { recursive: true, mode: 0o700 });
      renameSync(part, this.#parts.folder.blob(sha));
    }
    for (let attempt = 0; ; attempt++) {
      const file = join(incoming, `${newId()}.db`);
      const response = await this.#download(url, 'db', file, 0);
      try {
        if (sha256File(file) !== response.headers.get('x-sha256')) throw new BoardError('backup_damaged', { what: 'board.db' });
        const copy = db.inspectCopy(file);
        // The server tidies drafts by itself now and then; then the count changes and it asks once more.
        if (JSON.stringify(copy.fingerprint) !== JSON.stringify(frozen.fingerprint)) {
          if (attempt) throw new BoardError('backup_damaged', { what: 'board.db' });
          frozen = await this.#ask<FreezeAnswer>(url, 'POST', 'freeze', this.#asking(this.#file.pending!.term));
          continue;
        }
        await this.#parts.swap(file);
        return;
      } finally {
        rmSync(file, { force: true });
        for (const end of ['-wal', '-shm']) rmSync(`${file}${end}`, { force: true });
      }
    }
  }

  /** Continues a cut download where it stopped. */
  async #download(url: string, path: string, file: string, from: number): Promise<Response> {
    const response = await this.#request(url, 'GET', path, undefined, FETCH_MS, from ? { range: `bytes=${from}-` } : {});
    const append = from > 0 && response.status === 206;
    try {
      await pipeline(Readable.fromWeb(response.body as never), createWriteStream(file, { flags: append ? 'a' : 'w', mode: 0o600 }));
    } catch {
      // What arrived stays in the file, and the next try asks only for the rest.
      throw new BoardError('home_unreachable', { name: this.#peerName(url) });
    }
    return response;
  }

  // ---- What the other home asks --------------------------------------------------------------------------------

  hello(input: Input<'peerHello'>): HelloAnswer {
    const store = this.#parts.store();
    const { tip, known } = store.read(store.system, (x) => ({ tip: db.tip(x), known: input.tip ? db.holds(x, input.tip) : true }));
    if (this.#file.peer?.home_id === input.home_id) this.#save({ peer: this.#learn(input) });
    const taking = this.#file.pending?.role === 'taking' ? this.#file.pending.home_id : null;
    return { ...this.#self(), tip, moved_to: this.#file.moved_to, known, taking_from: taking };
  }

  /** Stops taking changes, for the home that takes the board with a newer term. The same home can ask again. */
  freeze(input: Input<'peerFreeze'>): FreezeAnswer {
    const { state, term, pending, moved_to } = this.#file;
    const same = pending?.role === 'giving' && pending.home_id === input.home_id;
    if (state === 'closed') {
      if (moved_to?.home_id !== input.home_id) throw new BoardError('home_stale', { name: moved_to?.name ?? '' });
    } else if (state === 'moving' && pending?.role === 'giving') {
      if (!same) throw new BoardError('home_moving', { name: this.#file.name });
      if (input.term > pending.term || this.#file.problem) this.#save({ pending: { ...pending, term: Math.max(input.term, pending.term) }, problem: null });
    } else if (state === 'arriving') {
      throw new BoardError('home_arriving', { name: this.#file.name });
    } else if (input.term <= term) {
      throw new BoardError('home_stale', { name: this.#file.name });
    } else {
      this.#save({ state: 'moving', pending: { home_id: input.home_id, term: input.term, at: new Date().toISOString(), role: 'giving' }, problem: null, peer: this.#learn({ ...input, state: 'arriving' }) });
    }
    const store = this.#parts.store();
    return { ...this.#self(), tip: store.read(store.system, (x) => db.tip(x)), fingerprint: store.fingerprint() };
  }

  /** The other home opened. It can tell its address again later, when it finds it. */
  done(input: Input<'peerDone'>): Self {
    const { state, pending, moved_to } = this.#file;
    const giving = state === 'moving' && pending?.role === 'giving' && pending.home_id === input.home_id && input.term >= pending.term;
    const again = state === 'closed' && moved_to?.home_id === input.home_id;
    if (!giving && !again) throw new BoardError('home_stale', { name: this.#file.name });
    this.#save({ state: 'closed', pending: null, searching: false, problem: null, moved_to: { home_id: input.home_id, term: Math.max(input.term, moved_to?.term ?? 0), name: input.name, url: input.url }, peer: this.#learn({ ...input, state: 'open' }) });
    return this.#self();
  }

  /** Both changed apart: this one stops and waits for the owner to choose. */
  conflict(input: Input<'peerDone'>): Self {
    const { pending } = this.#file;
    if (!(pending?.role === 'giving' && pending.home_id === input.home_id)) throw new BoardError('home_stale', { name: this.#file.name });
    this.#save({ state: 'conflict', pending: null, problem: 'diverged', peer: this.#learn({ ...input, state: 'open' }) });
    return this.#self();
  }

  /**
   * The owner kept the board of the other home: this one stops taking changes, writes its whole board in a file closed with the
   * passphrase, and closes. Asked again by the same home after a cut, it answers with the file it already wrote.
   */
  aside(input: Input<'peerAside'>): Promise<Self & { file: string }> {
    return this.#alone(async () => {
      const { state, term, peer, moved_to, aside } = this.#file;
      const { passphrase, ...asker } = input;
      if (state === 'closed' && moved_to?.home_id === asker.home_id && aside) return { ...this.#self(), file: aside };
      const theirs = peer?.home_id === asker.home_id;
      if (!theirs || !(state === 'conflict' || (state === 'open' && asker.term > term))) throw new BoardError('home_stale', { name: this.#file.name });
      // Nothing changes here while the file is written.
      if (state === 'open') this.#save({ state: 'conflict', problem: 'diverged' });
      const path = await this.#parts.aside(passphrase, this.#file.name);
      this.#save({ state: 'closed', pending: null, searching: false, problem: null, aside: basename(path), moved_to: { home_id: asker.home_id, term: Math.max(asker.term, term), name: asker.name, url: asker.url }, peer: this.#learn({ ...asker, state: 'open' }) });
      return { ...this.#self(), file: basename(path) };
    });
  }

  /** What changed here and in the other home after the last change both have alike. Only reads; the other one is asked here. */
  async compare(after?: number): Promise<HomeCompare> {
    const { peer, base, problem } = this.#file;
    const common = peer?.common ?? base;
    const from = after ?? common?.seq ?? 0;
    const side = (self: Self, changes: HomeChanges): HomeSide => {
      const { commits: _, ...rest } = changes;
      return { home_id: self.home_id, name: self.name, term: self.term, state: self.state, ...rest };
    };
    const here = side(this.#self(), this.changes(from));
    if (!peer?.url || problem === 'no_link') return { common, here, there: null, there_error: peer ? 'unreachable' : 'no_peer' };
    const there = await this.#ask<Self & HomeChanges>(peer.url, 'GET', `changes?after=${from}`).catch(() => null);
    return { common, here, there: there && side(there, there), there_error: there ? null : 'unreachable' };
  }

  /** For the other home: what changed here after that point, with who this one is. */
  peerChanges(after: number): Self & HomeChanges {
    return { ...this.#self(), ...this.changes(after) };
  }

  changes(after: number): HomeChanges {
    const store = this.#parts.store();
    return store.read(store.system, (x) => db.changesSince(x, after));
  }

  /** Answers a device that asks whether this address is its board, without seeing its key. */
  proof(input: Input<'homeProof'>, instanceId: string): HomeProof {
    const store = this.#parts.store();
    const now = new Date().toISOString();
    const tokens = store.read(store.system, (x) => db.allTokens(x)).filter((token) => !token.revoked_at && (!token.expires_at || token.expires_at > now));
    for (const token of tokens) {
      const hash = Buffer.from(token.hash, 'hex');
      if (createHmac('sha256', hash).update('tb-proof-id-v1').digest('hex') !== input.who) continue;
      const { home_id, term, state, url, since, arrived } = this.#file;
      if (state === 'open' && since && !arrived[token.id]) this.#save({ arrived: { ...arrived, [token.id]: now } });
      const proof = { instance_id: instanceId, home_id, term, state, url };
      const key = createHmac('sha256', hash).update('tb-proof-v1').digest();
      return { ...proof, mac: createHmac('sha256', key).update(proofText(input.nonce, proof)).digest('hex') };
    }
    throw new BoardError('unauthorized');
  }

  echo = (nonce: string): { home_id: string; mac: string } => ({ home_id: this.#file.home_id, mac: createHmac('sha256', this.#echo).update(nonce).digest('hex') });

  // ---- What the owner asks -------------------------------------------------------------------------------------

  /**
   * Makes this home the one that takes changes, with a term above every one it knows. Without `alone`, it first asks the other
   * home to give what it has; when that one does not answer, this one opens alone and keeps looking for it. With `wait` it does
   * not open: the owner tries again, or opens alone knowing what stays there.
   */
  takeOver({ alone = false, wait = false }: Input<'takeOver'> = {}): Promise<TakeOver> {
    return this.#alone(async () => {
      const file = this.#file;
      if (file.state === 'open') return { home: this.info(), result: 'done', brought: 0 };
      if (file.state === 'conflict') throw this.error();
      // «Use this one again» while the other did not come back for what it asked: nothing to take from it.
      if (file.state === 'moving') alone = true;
      this.#frozen = false;
      const target = file.state === 'closed' && file.moved_to ? { home_id: file.moved_to.home_id, url: file.moved_to.url, term: file.moved_to.term } : file.peer;
      const term = Math.max(file.term, target?.term ?? 0, file.pending?.term ?? 0, file.moved_to?.term ?? 0) + 1;
      const linked = file.problem !== 'no_link';
      if (!alone && target?.url && linked) {
        // Where the board lives, as far as the other one knows: itself, or where it went.
        let there: MovedTo | null = null;
        try {
          const other = await this.#hello(target.url);
          there = other.state === 'closed' ? other.moved_to : { home_id: other.home_id, term: other.term, name: other.name, url: other.url };
          if (other.state === 'closed' && other.moved_to?.home_id !== file.home_id) throw new Stop('stale');
          if (!other.known) throw new Stop('diverged');
          const brought = await this.#takeFrom(target.url, term, other);
          return { home: this.info(), result: 'done', brought };
        } catch (error) {
          if (error instanceof Stop) {
            if (this.#file.pending?.role === 'taking') this.#save({ pending: null });
            if (error.result === 'diverged' && this.#file.state === 'open') return { home: this.info(), result: 'diverged', brought: 0 };
            this.#save({ problem: error.result });
            return { home: this.info(), result: error.result, brought: 0, ...(error.result === 'stale' && { there }) };
          }
          if (!(error instanceof BoardError) || !['home_unreachable', 'home_moving', 'home_arriving', 'home_conflict'].includes(error.code)) throw error;
          // Already open with what came from there: only the last message was lost, and the search sends it again.
          if (this.#file.state === 'open') return { home: this.info(), result: 'quiet', brought: 0 };
          if (this.#frozen) throw error;
          if (this.#file.pending?.role === 'taking') this.#save({ pending: null });
          if (wait) throw error;
        }
      }
      const store = this.#parts.store();
      // A restored copy keeps the point it came from: it is the last one both homes have alike.
      const base = file.state === 'arriving' ? file.base : store.read(store.system, (x) => db.tip(x));
      const peer = target && file.peer?.home_id === target.home_id ? { ...file.peer, common: base } : file.peer;
      this.#save({ state: 'open', term, base, pending: null, moved_to: null, peer, searching: Boolean(peer?.url && linked), problem: linked ? (peer?.url ? 'unreachable' : null) : peer ? 'no_link' : null });
      return { home: this.info(), result: linked ? 'quiet' : 'no_link', brought: 0 };
    });
  }

  /** «¿<name> ya no existe?»: stops looking for the other home, and its notice goes. `on` looks again, as the undo. */
  search(on: boolean): HomeInfo {
    const { state, peer, problem } = this.#file;
    if (state === 'open' && peer?.url && (!problem || problem === 'unreachable')) this.#save({ searching: on, problem: on ? 'unreachable' : null });
    return this.info();
  }

  /**
   * Both homes changed apart, and the owner chooses in the one where the board lives. `here` keeps this board: the other one
   * gives its commits, writes its board in a file and closes. `there` writes this board in a file here and takes the other one's,
   * like a move. Either way nothing is lost, and the file opens with `passphrase`, which the route checked.
   */
  choose({ keep, passphrase }: Input<'homeChoose'>): Promise<HomeChoice> {
    return this.#alone(async () => {
      const { state, problem, peer } = this.#file;
      if (state !== 'open') throw this.error();
      if (problem !== 'diverged' || !peer) throw new BoardError('home_chosen');
      if (!peer.url) throw new BoardError('home_unreachable', { name: peer.name });
      const url = peer.url;
      const other = await this.#hello(url);
      if (other.home_id !== peer.home_id) throw new BoardError('home_stale', { name: other.name });
      if (keep === 'here') {
        // The commits of the collector there are kept here too: it would not send them again.
        const after = peer.common?.seq ?? this.#file.base?.seq ?? 0;
        if (other.state !== 'closed') this.#again(await this.#ask<HomeChanges>(url, 'GET', `changes?after=${after}`));
        const kept = await this.#ask<Self & { file: string }>(url, 'POST', 'aside', { ...this.#asking(this.#file.term), passphrase } satisfies Input<'peerAside'>, FETCH_MS);
        this.#save({ searching: false, problem: null, peer: this.#learn(kept, { state: 'closed' }) });
        return { home: this.info(), where: kept.name, file: kept.file };
      }
      const term = this.#file.term;
      const file = basename(await this.#parts.aside(passphrase, this.#file.name));
      this.#save({ pending: { home_id: other.home_id, term, at: new Date().toISOString(), role: 'taking' } });
      const frozen = await this.#ask<FreezeAnswer>(url, 'POST', 'freeze', this.#asking(term));
      this.#frozen = true;
      await this.#bring(url, frozen);
      this.#save({ state: 'open', base: frozen.tip, pending: null, problem: null, searching: false, aside: file, peer: this.#learn(frozen, { state: 'moving', common: frozen.tip }) });
      await this.#done(url).catch(() => {});
      this.#save({ peer: this.#learn(frozen, { state: 'closed' }) });
      return { home: this.info(), where: this.#file.name, file };
    });
  }

  /** «Did you already open it elsewhere, and it did not hear?» Can be repeated to fix the address. */
  close(url: string | null | undefined): HomeInfo {
    const { peer, term, moved_to } = this.#file;
    const there = moved_to ?? { home_id: peer?.home_id ?? null, term: Math.max(term, peer?.term ?? 0) + 1, name: peer?.name ?? '', url: null };
    this.#save({ state: 'closed', pending: null, searching: false, moved_to: { ...there, url: url ? homeAddress(url) : url === null ? null : there.url } });
    return this.info();
  }

  /**
   * Finds, checks and keeps the address of this home. `{}` looks for it in Tailscale, `serve` also creates the entry when it is
   * missing, and `url` takes it by hand. Three checks, in this order: the name is this computer's, the entry is not open to the
   * internet, and the home reaches itself there. When one fails nothing is kept. Then it tells the other home.
   */
  async address(input: Input<'homeAddress'> = {}): Promise<{ url: string; visible: boolean }> {
    const base = input.url ? await this.#byHand(input.url) : await this.#find(Boolean(input.serve));
    this.#visible = true;
    if (base !== this.#file.url) {
      this.#save({ url: base });
      const peer = this.#file.peer;
      if (this.isOpen && peer?.url && (peer.state === 'closed' || peer.state === 'moving')) await this.#alone(() => this.#done(peer.url!)).catch(() => {});
    }
    return { url: base, visible: !isLocalAddress(base) };
  }

  /** At start and every 10 minutes: calls itself at its address, and without one looks for it quietly. Only reads Tailscale. */
  async look(): Promise<void> {
    const url = this.#file.url;
    if (url && (await this.#reaches(url))) {
      this.#visible = true;
      return;
    }
    if (url) this.#visible = false;
    // A new entry, or a computer that changed its name, is found again; until then the old address stays.
    await this.address({}).catch(() => {});
  }

  get #tailscale(): Tailscale {
    return this.#parts.tailscale ?? new Tailscale();
  }

  async #tailnet(): Promise<Tailnet> {
    try {
      return await this.#tailscale.look();
    } catch (error) {
      throw addressError(error instanceof TailscaleProblem ? error.why : 'tailscale_missing', error instanceof TailscaleProblem ? error.link : null);
    }
  }

  async #find(serve: boolean): Promise<string> {
    if (!this.#port) throw addressError('address_missing');
    let tailnet = await this.#tailnet();
    const mine = (net: Tailnet) => net.entries.filter((entry) => entry.host === net.name && reaches(entry, this.#port));
    // Only adds its own entry: a port that Tailscale already serves for something else is left as it is.
    const taken = tailnet.entries.some((entry) => entry.host === tailnet.name && entry.port === this.#port && !reaches(entry, this.#port));
    if (serve && !mine(tailnet).length && !taken) {
      try {
        await this.#tailscale.serve(this.#port);
      } catch (error) {
        throw addressError(error instanceof TailscaleProblem ? error.why : 'tailscale_denied', error instanceof TailscaleProblem ? error.link : null);
      }
      tailnet = await this.#tailnet();
    }
    const found = mine(tailnet);
    if (!found.length) throw addressError('address_missing');
    const closed = found.find((entry) => !entry.funnel);
    if (!closed) throw addressError('address_public');
    const base = homeAddress(`https://${closed.host}:${closed.port}`);
    if (!(await this.#reaches(base))) throw addressError('address_unreachable');
    return base;
  }

  async #byHand(url: string): Promise<string> {
    const base = homeAddress(url);
    const at = new URL(base);
    // Plain http away from this computer is not an entry of Tailscale: it goes some other way, maybe across the internet.
    if (at.protocol !== 'https:' && !isLocalAddress(base)) throw addressError('address_public');
    if (!isLocalAddress(base)) {
      // Without the program of Tailscale, only the call to itself counts.
      const tailnet = await this.#tailnet().catch(() => null);
      if (tailnet) {
        const host = at.hostname.toLowerCase();
        if (host !== tailnet.name) throw addressError('address_other_machine');
        const port = Number(at.port || 443);
        if (tailnet.entries.some((entry) => entry.host === host && entry.port === port && entry.funnel)) throw addressError('address_public');
      }
    }
    if (!(await this.#reaches(base))) throw addressError('address_unreachable');
    return base;
  }

  /** Calls itself at that address with a random number: only this same server can answer it. */
  async #reaches(base: string): Promise<boolean> {
    const nonce = randomBytes(32).toString('hex');
    const answer = await (this.#parts.send ?? fetch)(`${base}/api/v1/home/echo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ nonce }), signal: AbortSignal.timeout(ASK_MS) })
      .then((response) => (response.ok ? (response.json() as Promise<{ home_id?: string; mac?: string }>) : null))
      .catch(() => null);
    return Boolean(answer && answer.home_id === this.#file.home_id && answer.mac === this.echo(nonce).mac);
  }

  /** A device saw another home. Only a hint: this home asks that one itself. */
  seen(url: string): Promise<HomeInfo> {
    return this.#alone(async () => {
      const base = homeAddress(url);
      if (base === this.#file.url) return this.info();
      const other = await this.#hello(base).catch(() => null);
      if (!other || other.home_id === this.#file.home_id) return this.info();
      if (this.isOpen && other.state === 'open' && other.term > this.#file.term) this.#outdated(other);
      return this.info();
    });
  }
}

function sha256File(file: string): string {
  const hash = createHash('sha256');
  const size = statSync(file).size;
  const buffer = Buffer.alloc(1024 * 1024);
  const fd = openSync(file, 'r');
  try {
    for (let at = 0; at < size; ) {
      const read = readSync(fd, buffer, 0, buffer.length, at);
      if (!read) break;
      hash.update(buffer.subarray(0, read));
      at += read;
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest('hex');
}

// ---- Routes ------------------------------------------------------------------------------------------------------

type AnyContext = Context<any>;

const parse = <K extends keyof typeof schemas>(schema: K, text: string): Input<K> => {
  let value: unknown;
  try {
    value = text ? JSON.parse(text) : {};
  } catch {
    throw new BoardError('invalid', { path: 'body', message: 'JSON' });
  }
  const result = schemas[schema].safeParse(value);
  if (!result.success) throw new BoardError('invalid', { path: result.error.issues[0]!.path.join('.') || 'body', message: result.error.issues[0]!.message });
  return result.data as Input<K>;
};

/** Routes without the key of a device: the other home, with the link key, and anyone asking for the proof or the echo. */
export function homeRoutes(api: Hono<any>, parts: { home: () => Home; store: () => db.Store; folder: DataFolder; linkKey: () => string }): void {
  const peer = async <K extends keyof typeof schemas>(c: AnyContext, schema?: K): Promise<Input<K>> => {
    const text = c.req.method === 'GET' ? '' : await c.req.text();
    if (text.length > 64 * 1024) throw new BoardError('too_large', { kind: 'JSON', max: 1 });
    const url = new URL(c.req.url);
    checkMove(parts.linkKey(), c.req.header('authorization'), c.req.method, `${url.pathname}${url.search}`, text);
    return (schema ? parse(schema, text) : {}) as Input<K>;
  };
  api.post('/home/peer/hello', async (c) => c.json(parts.home().hello(await peer(c, 'peerHello'))));
  api.post('/home/peer/freeze', async (c) => c.json(parts.home().freeze(await peer(c, 'peerFreeze'))));
  api.post('/home/peer/done', async (c) => c.json(parts.home().done(await peer(c, 'peerDone'))));
  api.post('/home/peer/conflict', async (c) => c.json(parts.home().conflict(await peer(c, 'peerDone'))));
  api.post('/home/peer/aside', async (c) => c.json(await parts.home().aside(await peer(c, 'peerAside'))));
  api.get('/home/peer/changes', async (c) => {
    await peer(c);
    const after = c.req.query('after') ?? '0';
    if (!/^\d{1,15}$/.test(after)) throw new BoardError('invalid', { path: 'after', message: after });
    return c.json(parts.home().peerChanges(Number(after)));
  });
  api.get('/home/peer/blobs', async (c) => {
    await peer(c);
    const store = parts.store();
    return c.json(store.read(store.system, db.blobList));
  });
  api.get('/home/peer/blobs/:sha', async (c) => {
    await peer(c);
    const sha = c.req.param('sha');
    const file = parts.folder.blob(sha);
    if (!SHA.test(sha) || !existsSync(file)) throw new BoardError('not_found', { what: sha });
    const size = statSync(file).size;
    const from = Number(/^bytes=(\d+)-$/.exec(c.req.header('range') ?? '')?.[1] ?? 0);
    if (from >= size && size > 0) return c.body(null, 416);
    const stream = Readable.toWeb(createReadStream(file, { start: from })) as ReadableStream;
    return new Response(stream, { status: from ? 206 : 200, headers: { 'content-type': 'application/octet-stream', 'content-length': String(size - from), ...(from && { 'content-range': `bytes ${from}-${size - 1}/${size}` }) } });
  });
  api.get('/home/peer/db', async (c) => {
    await peer(c);
    const file = join(parts.folder.tmp, `${newId()}.db`);
    parts.store().copyTo(file);
    const hash = sha256File(file);
    const size = statSync(file).size;
    const source = createReadStream(file);
    source.once('close', () => rmSync(file, { force: true }));
    return new Response(Readable.toWeb(source) as ReadableStream, { headers: { 'content-type': 'application/octet-stream', 'content-length': String(size), 'x-sha256': hash } });
  });

  // A page of the new address asks from another site, without credentials: the origin check lets this one through.
  api.post('/home/proof', async (c) => c.json(parts.home().proof(parse('homeProof', await c.req.text()), parts.store().instanceId)));
  api.post('/home/echo', async (c) => c.json(parts.home().echo(parse('homeEcho', await c.req.text()).nonce)));
}

function addressError(reason: AddressReason, link: string | null = null): BoardError {
  return new BoardError('home_address', { why: t(`address.${reason}`) }, { reason, ...(link && { link }) });
}
