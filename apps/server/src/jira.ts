import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, rmSync } from 'node:fs';
import {
  filesByName,
  findJiraIssues,
  isJiraImage,
  JIRA,
  jiraCloudId,
  JiraError,
  jiraFields,
  jiraMemory,
  jiraSite,
  moveJiraIssue,
  readJira,
  readJiraComments,
  readJiraFile,
  readJiraFiles,
  readJiraIssue,
  readJiraStatus,
  readJiraTargets,
  type JiraAccess,
  type JiraFileMode,
  type JiraHosts,
} from '@task-board/connectors';
import { BoardError, newId, PROJECT_KEY, type Input, type JiraComments, type JiraFileLink, type JiraFound, type JiraIssueView, type JiraMove, type JiraState, type UploadLimits } from '@task-board/core';
import { createProject, listProjects, listSpaces, type Store } from '@task-board/db';
import { replaceJson, type DataFolder } from './config.ts';

interface Link extends JiraAccess {
  project_id: string;
  connected_at: string;
  expires_on: string | null;
  sprint_field: string | null;
  /** The summary of the development panel. Absent in files from before: looked up on the next reading. */
  dev_field?: string | null;
  /** The owner lets the app move tasks. Absent in files from before: off. */
  writes?: boolean;
  /** Jira said this key reads and cannot write. Forgotten with another key, or when a move works. */
  read_only?: boolean;
  /** The order of the columns the owner gave, for when the key cannot read the board. Absent: by the kind of state. */
  order?: string[] | null;
}
type Tasks = Pick<JiraState, 'read_at' | 'error' | 'sprints' | 'items' | 'columns' | 'column_names'>;

/** Tasks kept by a version before: what they lack is said as unknown, and they count as of the owner. */
function normal(tasks: Tasks | null): Tasks | null {
  if (!tasks || !Array.isArray(tasks.items)) return tasks;
  return {
    ...tasks,
    items: tasks.items.map((item) => ({
      ...item,
      status_id: item.status_id ?? '',
      column: item.column ?? null,
      type: item.type ?? { kind: item.parent_key ? 'sub' : 'task', name: '' },
      assignee: item.assignee ?? null,
      mine: item.mine ?? true,
      since: item.since ?? item.updated_at,
      code: item.code ?? null,
    })),
  };
}

/** A file of Jira that the owner asked to see. Only in memory: a restart, another key or five minutes end it. */
interface Shown {
  link: Link;
  id: string;
  mode: JiraFileMode;
  name: string;
  mime: string;
  max: number;
  expires: number;
}

/** One line of `jira-log.json`. Never the key, titles, names, texts or addresses. */
interface Logged {
  at: string;
  kind: 'move' | 'read';
  device: string;
  key: string;
  from: string | null;
  to: string | null;
  transition: string | null;
  undo: boolean;
  /** `moved`, or the code of the failure. */
  result: string;
}

const UNDO_MS = 60_000;
const LINK_MS = 5 * 60_000;
const MAX_LINKS = 2000;
const LOG_LINES = 500;
/** At most this many moves in this time, one at a time. */
const MOVES = 30;
const MOVES_MS = 5 * 60_000;

/** What Jira said, as the board says it. A missing task and a wait have codes of their own. */
export function jiraFailure(error: unknown, missing: BoardError = new BoardError('jira_down')): unknown {
  if (!(error instanceof JiraError)) return error;
  if (error.problem === 'wait') return new BoardError('jira_wait', { seconds: error.seconds }, { seconds: error.seconds });
  if (error.problem === 'missing') return missing;
  if (error.problem === 'refused') return new BoardError('jira_no_move');
  return new BoardError(`jira_${error.problem}`);
}

function saved<T>(file: string): T | null {
  if (!existsSync(file)) return null;
  chmodSync(file, 0o600);
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

/**
 * What the owner has assigned in Jira, read every few minutes. The key and the tasks live in two
 * files of their own: no copy takes them, no search finds them and no agent can ask for them.
 */
export class Jira {
  readonly #store: Store;
  readonly #folder: DataFolder;
  readonly #hosts: JiraHosts;
  #link: Link | null;
  #tasks: Tasks | null;
  #reading: Promise<void> | null = null;
  #removed: { link: Link; timer: NodeJS.Timeout } | null = null;
  #closed = false;
  readonly #shown = new Map<string, Shown>();
  #moving = false;
  #moves: number[] = [];
  /** What a reading learns that only changes with the task. */
  readonly #memory = jiraMemory();

  constructor(store: Store, folder: DataFolder, hosts: JiraHosts = JIRA) {
    this.#store = store;
    this.#folder = folder;
    this.#hosts = hosts;
    this.#link = saved<Link>(folder.jiraKey);
    this.#tasks = normal(saved<Tasks>(folder.jiraTasks));
    // The board of this folder can be another one now, and this belongs to the one before.
    if (!this.#link || !this.#tasks || !this.#projects().some((project) => project.id === this.#link!.project_id)) this.#erase();
  }

  state(): JiraState | null {
    if (!this.#link || !this.#tasks) return null;
    const { project_id, site, connected_at, expires_on, writes, read_only, order } = this.#link;
    return { project_id, site, connected_at, expires_on, writes: writes === true, read_only: read_only === true, order: order?.length ? order : null, ...this.#tasks };
  }

  async connect({ site: address, email, token, expires_on }: Input<'connectJira'>): Promise<JiraState> {
    if (this.#link) throw new BoardError('jira_on');
    const site = jiraSite(address);
    if (!site) throw new BoardError('jira_site');
    return this.#start(async () => ({ site, cloud_id: await jiraCloudId(site, this.#hosts), email, token }), { connected_at: new Date().toISOString(), expires_on: expires_on ?? null });
  }

  /** Same site and same email, with another key. */
  async setToken({ token, expires_on }: Input<'setJiraToken'>): Promise<JiraState> {
    const link = this.#need();
    return this.#start(async () => ({ site: link.site, cloud_id: link.cloud_id, email: link.email, token }), { connected_at: link.connected_at, expires_on: expires_on ?? null, writes: link.writes === true, order: link.order ?? null }, link);
  }

  /** Never fails because of Jira: what it had stays, with the reason. */
  async read(): Promise<JiraState> {
    this.#need();
    await (this.#reading ??= this.#refresh().finally(() => (this.#reading = null)));
    return this.state() ?? this.#off();
  }

  /** A rejected key is not tried again by itself. */
  async readIfDue(): Promise<void> {
    if (this.#link && this.#tasks?.error !== 'key') await this.read().catch((error) => this.#closed || console.error(error));
  }

  remove(): void {
    const link = this.#need();
    this.#forget();
    this.#removed = { link, timer: setTimeout(() => this.#forget(), UNDO_MS).unref() };
    this.#erase();
    this.#tell(link.project_id, 'removed');
  }

  /** For the undo. What had arrived was erased, so it is read again. Moving starts off again. */
  async restore(): Promise<JiraState> {
    if (this.#link) throw new BoardError('jira_on');
    const link = this.#removed?.link ?? this.#off();
    return this.#start(async () => link, { ...link, writes: false });
  }

  /** The order of the columns, read again at once so that every task takes its place. Null goes back to the kinds. */
  async setOrder(order: string[] | null): Promise<JiraState> {
    const link = this.#need();
    // A reading already on its way has the order before: it ends, and another one starts.
    await this.#reading?.catch(() => undefined);
    const now = this.#need();
    this.#save({ ...now, order: order?.length ? order : null });
    this.#tell(link.project_id, 'updated');
    return this.read();
  }

  /** The switch to move tasks from the app. */
  setWrites(on: boolean): JiraState {
    const link = this.#need();
    this.#save({ ...link, writes: on });
    this.#tell(link.project_id, 'updated');
    return this.state()!;
  }

  /** When this home stops being the open one. Nothing is told: the board may not take writes now. */
  writesOff(): void {
    if (this.#link?.writes) this.#save({ ...this.#link, writes: false });
  }

  /**
   * Moves a task of the list through one transition that Jira offers now, from the state the screen showed. Sent
   * once: a failure is read again and said, never tried again.
   */
  async move(key: string, { transition, from, to, undo = false }: Input<'moveJira'>, device: string): Promise<JiraMove> {
    const link = this.#need();
    const line = { kind: 'move' as const, device, key, from, to, transition, undo };
    if (!link.writes) throw this.#log(line, new BoardError('jira_writes_off'));
    // Only what is assigned to the owner moves from here. What is not in the list is not written down.
    this.#listed(key);
    if (this.#tasks?.items.find((item) => item.key === key)?.mine !== true) throw new BoardError('not_found', { what: key });
    if (this.#moving) throw this.#log(line, new BoardError('jira_wait', { seconds: 2 }, { seconds: 2 }));
    const now = Date.now();
    this.#moves = this.#moves.filter((at) => at > now - MOVES_MS);
    if (this.#moves.length >= MOVES) {
      const seconds = Math.max(1, Math.ceil((this.#moves[0]! + MOVES_MS - now) / 1000));
      throw this.#log(line, new BoardError('jira_wait', { seconds }, { seconds }));
    }
    this.#moving = true;
    try {
      const failed = (error: unknown) => jiraFailure(error, new BoardError('not_found', { what: key }));
      const [status, targets] = await Promise.all([readJiraStatus(link, key, this.#hosts), readJiraTargets(link, key, this.#columnsOf(key), this.#hosts)]).catch((error: unknown) => {
        throw failed(error);
      });
      if (status.id !== from) throw new BoardError('jira_moved', { name: status.name }, { status });
      const target = targets.find((one) => one.transition === transition && one.status === to);
      if (!target) throw new BoardError('jira_no_move');
      if (target.in_jira) throw new BoardError('jira_in_jira', {}, { url: `${JIRA.site(link.site)}/browse/${key}` });
      if (this.#closed || this.#link !== link || !link.writes) throw new BoardError('jira_writes_off');

      this.#moves.push(Date.now());
      try {
        await moveJiraIssue(link, key, transition, this.#hosts);
      } catch (error) {
        if (!(error instanceof JiraError)) throw error;
        if (error.problem === 'unsure') {
          // Sent, and no answer: what Jira shows now says it.
          const after = await readJiraStatus(link, key, this.#hosts).catch(() => null);
          if (!after) throw new BoardError('jira_unsure');
          if (after.id !== to) throw new BoardError('jira_no_move');
        } else if (error.problem === 'key') {
          // A key that reads and cannot write is not a broken key.
          const reads = await readJiraStatus(link, key, this.#hosts).then(() => true, () => false);
          if (reads) this.#readOnly(link, true);
          throw new BoardError(reads ? 'jira_read_only_key' : 'jira_key');
        } else if (error.problem === 'refused') throw new BoardError('jira_no_move');
        else throw failed(error);
      }
      this.#log(line, null);
      this.#readOnly(link, false);
      const issue = await readJiraIssue(link, key, this.#columnsOf(key), this.#hosts).catch(() => null);
      await this.read().catch(() => undefined);
      return { issue };
    } catch (error) {
      throw this.#log(line, error);
    } finally {
      this.#moving = false;
    }
  }

  /** What Jira said of the key, for the settings. Only while it is still the same key. */
  #readOnly(link: Link, on: boolean): void {
    const now = this.#link;
    if (!now || now.token !== link.token || (now.read_only === true) === on) return;
    this.#save({ ...now, read_only: on });
    this.#tell(now.project_id, 'updated');
  }

  close(): void {
    this.#closed = true;
    this.#forget();
    this.#shown.clear();
  }

  /** A task of the list, as it is in Jira right now. Nothing of it is kept. */
  async issue(key: string, device = ''): Promise<JiraIssueView> {
    const link = this.#listed(key);
    return this.#asking(readJiraIssue(link, key, this.#columnsOf(key), this.#hosts), key, device);
  }

  /** Tasks of Jira with these words, also those not in the list. Only read, and nothing of it is kept or written down. */
  async find(text: string): Promise<JiraFound[]> {
    const link = this.#need();
    try {
      return await findJiraIssues(link, text, this.#hosts);
    } catch (error) {
      throw jiraFailure(error);
    }
  }

  /** The comments before `start`, the newest first. */
  async comments(key: string, start: number, device = ''): Promise<JiraComments> {
    const link = this.#listed(key);
    return this.#asking((async () => readJiraComments(link, key, start, filesByName(await readJiraFiles(link, key, this.#hosts)), this.#hosts))(), key, device);
  }

  /** Addresses for files of a task. Jira is asked first, so only files that belong to it now are given. */
  async fileLinks({ key, items }: Input<'jiraFileLinks'>, limits: UploadLimits, device = ''): Promise<JiraFileLink[]> {
    const link = this.#listed(key);
    const files = await this.#asking(readJiraFiles(link, key, this.#hosts), key, device);
    const now = Date.now();
    for (const [token, shown] of this.#shown) if (shown.expires <= now) this.#shown.delete(token);
    return items.map(({ id, mode }) => {
      const file = files.find((one) => one.id === id);
      if (!file) throw new BoardError('not_found', { what: id });
      // Only a picture is shown, and its small version too. Everything else is saved.
      if (mode !== 'save' && !file.image) throw new BoardError('not_found', { what: id });
      const max = mode === 'save' ? limits.file : limits.image;
      const kind = mode === 'save' ? 'file' : 'image';
      if (mode !== 'thumb' && file.size > max) throw new BoardError('too_large', { kind, max: Math.round(max / 1e6) }, { max });
      if (this.#shown.size >= MAX_LINKS) this.#shown.delete(this.#shown.keys().next().value!);
      const token = randomBytes(24).toString('base64url');
      const expires = now + LINK_MS;
      this.#shown.set(token, { link, id, mode, name: file.name, mime: file.mime, max, expires });
      return { id, mode, path: `/jira-files/${token}`, expires_at: new Date(expires).toISOString() };
    });
  }

  /** Passes a file from Jira to the page as it arrives. Nothing is written. */
  async file(token: string, range: string | undefined, stop: AbortSignal): Promise<Response> {
    const shown = this.#shown.get(token);
    if (!shown || shown.expires <= Date.now() || shown.link !== this.#link) throw new BoardError('link_invalid');
    const response = await readJiraFile(shown.link, shown.id, shown.mode, shown.mode === 'thumb' ? undefined : range, this.#hosts, stop).catch((error: unknown) => {
      throw jiraFailure(error, new BoardError('not_found', { what: shown.id }));
    });
    const tooLarge = () => new BoardError('too_large', { kind: shown.mode === 'save' ? 'file' : 'image', max: Math.round(shown.max / 1e6) }, { max: shown.max });
    const length = Number(response.headers.get('content-length') ?? NaN);
    const type = (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
    const headers: Record<string, string> = {
      'content-security-policy': "sandbox; default-src 'none'",
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'cross-origin-resource-policy': 'cross-origin',
      'cache-control': 'no-store',
    };
    if (shown.mode === 'save') {
      headers['content-type'] = 'application/octet-stream';
      headers['content-disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(shown.name)}`;
    } else {
      // The type is the one Jira listed, or for the small version the one it sends, and only a picture.
      const mime = shown.mode === 'view' ? shown.mime : type;
      if (!isJiraImage(mime)) {
        await response.body?.cancel();
        throw new BoardError('jira_down');
      }
      headers['content-type'] = mime;
    }
    if (Number.isFinite(length) && length > shown.max) {
      await response.body?.cancel();
      throw tooLarge();
    }
    if (Number.isFinite(length)) headers['content-length'] = String(length);
    const part = response.status === 206 ? response.headers.get('content-range') : null;
    if (part) headers['content-range'] = part;
    if (shown.mode !== 'thumb') headers['accept-ranges'] = 'bytes';
    // Without a length, the bytes are counted on the way.
    let count = 0;
    const counted = response.body?.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          count += chunk.byteLength;
          if (count > shown.max) controller.error(tooLarge());
          else controller.enqueue(chunk);
        },
      }),
    );
    return new Response(counted ?? null, { status: part ? 206 : 200, headers });
  }

  #off(): never {
    throw new BoardError('jira_off');
  }
  #need(): Link {
    return this.#link ?? this.#off();
  }
  /** The tasks the last reading found: those of the owner and those around them. */
  #listed(key: string): Link {
    const link = this.#need();
    if (!this.#tasks?.items.some((item) => item.key === key)) throw new BoardError('not_found', { what: key });
    return link;
  }
  #columnsOf(key: string): string[][] | null {
    const sprint = this.#tasks?.items.find((item) => item.key === key)?.sprint;
    return (sprint && this.#tasks?.columns?.[sprint]) || null;
  }
  /** Reads are not written down, only their failures. */
  async #asking<T>(reading: Promise<T>, key: string, device: string): Promise<T> {
    try {
      return await reading;
    } catch (error) {
      throw this.#log({ kind: 'read', device, key, from: null, to: null, transition: null, undo: false }, jiraFailure(error, new BoardError('not_found', { what: key })));
    }
  }

  /** Writes down what happened and gives back the failure, if there was one. */
  #log(line: Omit<Logged, 'at' | 'result'>, error: unknown): unknown {
    if (error !== null && !(error instanceof BoardError)) return error;
    const before = saved<Logged[]>(this.#folder.jiraLog);
    const entry: Logged = { at: new Date().toISOString(), ...line, result: error?.code ?? 'moved' };
    replaceJson(this.#folder.jiraLog, [...(Array.isArray(before) ? before : []), entry].slice(-LOG_LINES));
    return error;
  }
  #save(link: Link): void {
    replaceJson(this.#folder.jiraKey, link);
    this.#link = link;
  }
  #forget(): void {
    clearTimeout(this.#removed?.timer);
    this.#removed = null;
  }
  #erase(): void {
    this.#link = this.#tasks = null;
    for (const file of [this.#folder.jiraKey, this.#folder.jiraTasks]) rmSync(file, { force: true });
  }

  /** The key is kept only after reading with it. */
  async #start(open: () => Promise<JiraAccess>, rest: Pick<Link, 'connected_at' | 'expires_on' | 'writes' | 'order'>, before: Link | null = null): Promise<JiraState> {
    const { access, fields, found } = await (async () => {
      const { site, cloud_id, email, token } = await open();
      const access = { site, cloud_id, email, token };
      const fields = await jiraFields(access, this.#hosts);
      return { access, fields, found: await readJira(access, fields, this.#hosts, this.#memory, rest.order ?? null) };
    })().catch((error: unknown) => {
      // Connecting reads only. Those failures do not happen here; if they do, it is that Jira did not answer well.
      throw jiraFailure(error instanceof JiraError && ['refused', 'unsure'].includes(error.problem) ? new JiraError('down') : error);
    });
    // Another window may have changed it while Jira answered.
    if (this.#closed || this.#link !== before) throw new BoardError(this.#link ? 'jira_on' : 'jira_off');
    this.#forget();
    const link: Link = { ...access, sprint_field: fields.sprint, dev_field: fields.dev, project_id: before?.project_id ?? this.#project(access.site), connected_at: rest.connected_at, expires_on: rest.expires_on, writes: rest.writes === true, ...(rest.order?.length && { order: rest.order }) };
    this.#save(link);
    this.#keep({ ...found, read_at: new Date().toISOString(), error: null });
    this.#tell(link.project_id, 'connected');
    return this.state()!;
  }

  async #refresh(): Promise<void> {
    const link = this.#link!;
    const before = this.#tasks!;
    let next: Tasks;
    let dev = link.dev_field;
    try {
      // A link from before did not look for the development panel.
      if (dev === undefined) dev = (await jiraFields(link, this.#hosts)).dev;
      next = { ...(await readJira(link, { sprint: link.sprint_field, dev }, this.#hosts, this.#memory, link.order ?? null)), read_at: new Date().toISOString(), error: null };
    } catch (error) {
      if (!(error instanceof JiraError)) throw error;
      next = { ...before, error: error.problem === 'key' ? 'key' : 'down' };
    }
    if (this.#closed || this.#link !== link) return;
    if (dev !== link.dev_field) this.#save({ ...link, dev_field: dev });
    this.#keep(next);
    const content = ({ read_at: _, ...rest }: Tasks) => JSON.stringify(rest);
    if (content(before) !== content(next)) this.#tell(link.project_id, 'updated');
  }

  #keep(tasks: Tasks): void {
    replaceJson(this.#folder.jiraTasks, tasks);
    this.#tasks = tasks;
  }

  /** Every open window looks again. The event does not say what changed. */
  #tell(project: string, op: string): void {
    this.#store.write(this.#store.system, null, (x) => x.emit({ entity: 'connection', id: project, op }));
  }

  #projects = () => this.#store.read(this.#store.system, (x) => [...listProjects(x, false), ...listProjects(x, true)]);

  /** The project that says its tasks come from Jira, or a new one where the agents do not look. */
  #project(site: string): string {
    return this.#store.write(this.#store.system, null, (x) => {
      const found = listProjects(x, false).find((project) => project.origin === 'jira');
      if (found) return found.id;
      const spaces = listSpaces(x);
      const space = (spaces.find((one) => !one.agents_can_read) ?? spaces[0]!).id;
      const base = site.toUpperCase().replace(/[^A-Z0-9]|^\d+/g, '').slice(0, 8);
      const name = site[0]!.toUpperCase() + site.slice(1);
      for (let n = 1; ; n++) {
        const key = `${PROJECT_KEY.test(base) ? base : 'JIRA'}${n > 1 ? n : ''}`;
        try {
          return createProject(x, { id: newId(), name, key, space, origin: 'jira' }).id;
        } catch (error) {
          if (!(error instanceof BoardError && error.code === 'duplicate') || n > 50) throw error;
        }
      }
    });
  }
}
