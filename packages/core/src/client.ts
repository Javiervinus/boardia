import { homeAddress, ProofError, proveHome } from './home.ts';
import { newId } from './ids.ts';
import type { DueHint, DueWords } from './due.ts';
import type { UploadLimits } from './limits.ts';
import type { Input } from './schemas.ts';
import type * as T from './types.ts';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/** The server did not answer. Different from an answer that says no. */
export class UnreachableError extends Error {
  override name = 'UnreachableError';
}

/** What a device knows about the home of its board. It never accepts an older one. */
export interface Place {
  url: string;
  instance_id: string | null;
  home_id: string | null;
  term: number;
}

/**
 * Following the board to its new home. The hint only counts when it comes from the address the device already uses;
 * the key goes to the new one only after that address proves it holds the board.
 */
export interface Follow {
  /** What the device saved the last time. */
  known?: Partial<Omit<Place, 'url'>> | undefined;
  /** Asks the home once, before the first request: a device that only reads would not hear it moved. */
  ask?: boolean | undefined;
  /** False leaves that address for later, as the app does before it may speak to it. */
  allow?: ((url: string) => boolean) | undefined;
  /** It learned more about the same home: worth keeping. */
  learned?: ((place: Place) => void | Promise<void>) | undefined;
  /** The board lives at another address now, and it proved it. From here on the key goes there. */
  moved: (place: Place & { previous_url: string }) => void | Promise<void>;
  /** The proof failed: the device stays where it was and tries again later. */
  failed?: ((url: string, error: ProofError) => void) | undefined;
}

export interface ClientOptions {
  /** The server address. A client never knows where that server lives. */
  url: string;
  token?: string | undefined;
  timeoutMs?: number | undefined;
  fetch?: typeof fetch | undefined;
  follow?: Follow | undefined;
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type Query = Record<string, string | number | boolean | undefined>;

export type ApiClient = ReturnType<typeof createClient>;

/** The passphrase travels next to the file, in letters that any header takes. */
export const copyHeaders = (passphrase?: string): Record<string, string> => ({ 'content-type': 'application/octet-stream', ...(passphrase && { 'x-passphrase': encodeURIComponent(passphrase) }) });

/** About two minutes: a move with its attachments already in place takes seconds. */
const MOVING_TRIES = 24;
/** After a failed proof: 30 seconds, then longer, up to 10 minutes. */
const REST = { first: 30_000, last: 600_000 };

export function createClient({ url, token, timeoutMs = 10_000, fetch: send = fetch, follow }: ClientOptions) {
  let base = url.replace(/\/+$/, '');
  const place: Place = { instance_id: null, home_id: null, term: 0, ...follow?.known, url: base };
  let asked = !follow?.ask;
  let following: Promise<boolean> | undefined;
  let rest = REST.first;
  let restUntil = 0;

  async function prove(to: string, gesture: boolean): Promise<boolean> {
    if (!follow || !token) return false;
    if (!gesture && Date.now() < restUntil) return false;
    let target: string;
    try {
      target = homeAddress(to);
    } catch {
      if (gesture) throw new ProofError('url');
      return false;
    }
    if (follow.allow && !follow.allow(target)) return false;
    try {
      const proof = await proveHome(target, token, { instance_id: place.instance_id, term: place.term }, send);
      const previous_url = base;
      base = target;
      Object.assign(place, { url: base, instance_id: proof.instance_id, home_id: proof.home_id, term: proof.term });
      [rest, restUntil] = [REST.first, 0];
      await follow.moved({ ...place, previous_url });
      return true;
    } catch (error) {
      if (!(error instanceof ProofError)) throw error;
      restUntil = Date.now() + rest;
      rest = Math.min(rest * 2, REST.last);
      follow.failed?.(to, error);
      if (gesture) throw error;
      return false;
    }
  }
  /** One proof at a time, whoever heard the hint. */
  const goTo = (to: string, gesture = false): Promise<boolean> => (following ??= prove(to, gesture).finally(() => (following = undefined)));

  /** What the own home said about itself. True when the device followed it somewhere else. */
  async function heard(block: T.HomeBlock | null | undefined, instance_id?: string): Promise<boolean> {
    if (!follow || !block) return false;
    let learned = false;
    if (instance_id && place.instance_id !== instance_id) {
      // The same address holds another board now: what was known belongs to the old one.
      Object.assign(place, { instance_id, home_id: null, term: 0 });
      learned = true;
    }
    if (block.state === 'open' && block.term >= place.term && (block.term !== place.term || block.home_id !== place.home_id)) {
      Object.assign(place, { home_id: block.home_id, term: block.term });
      learned = true;
    }
    if (learned) await follow.learned?.({ ...place });
    const to = block.moved_to?.url;
    if (block.state !== 'closed' || !to || !place.instance_id || block.moved_to!.term < place.term) return false;
    return goTo(to);
  }

  async function raw(method: Method, path: string, init: { query?: Query; body?: BodyInit; headers?: Record<string, string>; key?: string; timeoutMs?: number } = {}) {
    const query = new URLSearchParams();
    for (const [name, value] of Object.entries(init.query ?? {})) if (value !== undefined) query.set(name, String(value));
    const headers: Record<string, string> = { ...init.headers };
    if (token) headers.authorization = `Bearer ${token}`;
    if (method !== 'GET') headers['idempotency-key'] = init.key ?? newId();
    // While the board moves to another computer nobody can write for some seconds. The same key makes the retry safe.
    const retries = init.body instanceof ReadableStream ? 0 : MOVING_TRIES;
    if (!asked && path !== '/api/v1/me') {
      asked = true;
      await me().catch(() => {});
    }
    let followed = false;
    for (let attempt = 0; ; attempt++) {
      let response: Response;
      try {
        response = await send(`${base}${path}${query.size ? `?${query}` : ''}`, {
          method,
          headers,
          ...(init.body !== undefined && { body: init.body }),
          ...(init.body instanceof ReadableStream && { duplex: 'half' }),
          signal: AbortSignal.timeout(init.timeoutMs ?? timeoutMs),
        } as RequestInit);
      } catch (cause) {
        throw new UnreachableError(base, { cause });
      }
      if (response.ok) return response;
      const problem = (await response.json().catch(() => null)) as { error?: { code: string; message: string; details?: unknown } } | null;
      if (problem?.error?.code === 'home_moving' && attempt < retries) {
        await new Promise((wait) => setTimeout(wait, Math.min(10, Number(response.headers.get('retry-after')) || 5) * 1000));
        continue;
      }
      const details = problem?.error?.details as { home?: T.HomeBlock } | undefined;
      // The board moved: the same request, with the same key, goes once to the new home.
      if (!followed && !(init.body instanceof ReadableStream) && (await heard(details?.home))) {
        followed = true;
        continue;
      }
      throw new ApiError(response.status, problem?.error?.code ?? 'http', problem?.error?.message ?? `HTTP ${response.status}`, problem?.error?.details);
    }
  }

  type Me = { actor: T.ActorRef; kind: string; owner: boolean; instance_id: string; seq: number; limits: UploadLimits; token_id: string; home: T.HomeBlock };
  async function me(): Promise<Me> {
    asked = true;
    const answer = await json<Me>('GET', '/me');
    return (await heard(answer.home, answer.instance_id)) ? json<Me>('GET', '/me') : answer;
  }

  async function json<R>(method: Method, path: string, body?: unknown, options: { query?: Query; key?: string; timeoutMs?: number } = {}): Promise<R> {
    const response = await raw(method, `/api/v1${path}`, {
      ...options,
      ...(body !== undefined && { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
    });
    return (await response.json()) as R;
  }

  const at = encodeURIComponent;
  const LONG = { timeoutMs: 60 * 60_000 };

  return {
    raw,
    json,
    /** Where the requests go now. It changes when the board moves. */
    url: (): string => base,
    place: (): Place => ({ ...place }),
    /** A hint from the live channel of the own home. */
    heard: (block: T.HomeBlock | null | undefined): Promise<boolean> => heard(block),
    /** A gesture of the owner: the board lives at this address. It moves only if the address proves it. */
    moveTo: (to: string): Promise<boolean> => goTo(to, true),
    health: () => raw('GET', '/healthz').then((r) => r.json() as Promise<{ ok: true; version: string; instance_id: string; term: number; state: T.HomeState }>),
    me,
    pair: (body: Input<'pair'>) => json<{ token: string; instance_id: string; actor: T.ActorRef }>('POST', '/pair', body),
    pairingCode: () => json<{ code: string; expires_at: string; instance_id: string }>('POST', '/pairing-codes', {}),
    tokens: () => json<T.TokenInfo[]>('GET', '/tokens'),
    createToken: (body: Input<'createToken'>) => json<{ token: string; info: T.TokenInfo }>('POST', '/tokens', body),
    revokeToken: (id: string) => json<T.TokenInfo>('DELETE', `/tokens/${at(id)}`),
    /** Only in the first minute after taking it away. */
    restoreToken: (id: string) => json<T.TokenInfo>('POST', `/tokens/${at(id)}/restore`, {}),
    setLimits: (body: Input<'setLimits'>) => json<UploadLimits>('PUT', '/limits', body),

    spaces: (query: { archived?: boolean } = {}) => json<T.Space[]>('GET', '/spaces', undefined, { query }),
    createSpace: (body: Input<'createSpace'>) => json<T.Space>('POST', '/spaces', body),
    patchSpace: (ref: string, body: Input<'patchSpace'>) => json<T.Space>('PATCH', `/spaces/${at(ref)}`, body),
    archiveSpace: (ref: string) => json<T.Space>('POST', `/spaces/${at(ref)}/archive`, {}),
    restoreSpace: (ref: string) => json<T.Space>('POST', `/spaces/${at(ref)}/restore`, {}),
    statuses: () => json<T.Status[]>('GET', '/statuses'),
    labels: () => json<T.Label[]>('GET', '/labels'),
    createLabel: (body: Input<'createLabel'>) => json<T.Label>('POST', '/labels', body),
    patchLabel: (id: string, body: Input<'patchLabel'>) => json<T.Label>('PATCH', `/labels/${at(id)}`, body),

    overview: () => json<{ projects: T.ProjectOverview[]; collectors: T.CollectorState[]; seq: number }>('GET', '/overview'),
    projects: (query: { archived?: boolean } = {}) => json<T.Project[]>('GET', '/projects', undefined, { query }),
    shelf: () => json<T.Shelf>('GET', '/shelf'),
    projectKeys: () => json<T.TakenKey[]>('GET', '/project-keys'),
    project: (ref: string) => json<T.ProjectDetail>('GET', `/projects/${at(ref)}`),
    createProject: (body: Input<'createProject'>) => json<T.Project>('POST', '/projects', body),
    patchProject: (ref: string, body: Input<'patchProject'>) => json<T.Project>('PATCH', `/projects/${at(ref)}`, body),
    archiveProject: (ref: string) => json<T.Project>('POST', `/projects/${at(ref)}/archive`, {}),
    restoreProject: (ref: string) => json<T.Project>('POST', `/projects/${at(ref)}/restore`, {}),
    noteProject: (ref: string, text: string | null) => json<T.Project>('POST', `/projects/${at(ref)}/note`, { text }),
    setIcon: (ref: string, body: Input<'icon'>) => json<T.Project>('PUT', `/projects/${at(ref)}/icon`, body),
    setAutoIcon: (ref: string, attachment_ids: string[]) => json<T.Project>('PUT', `/projects/${at(ref)}/icon-auto`, { attachment_ids }),
    launch: (ref: string) => json<T.LaunchView>('GET', `/projects/${at(ref)}/launch`),
    repos: (query: { machine?: string } = {}) => json<T.Repo[]>('GET', '/repos', undefined, { query }),
    linkRepo: (ref: string, body: Input<'linkRepo'>) => json<T.Repo>('POST', `/projects/${at(ref)}/repos`, body),
    unlinkRepo: (id: string) => json<T.Repo>('DELETE', `/repos/${at(id)}`),

    createPage: (ref: string, body: Input<'createPage'>) => json<T.Page>('POST', `/projects/${at(ref)}/pages`, body),
    patchPage: (id: string, body: Input<'patchPage'>) => json<T.Page>('PATCH', `/pages/${at(id)}`, body),
    archivePage: (id: string) => json<T.Page>('POST', `/pages/${at(id)}/archive`, {}),
    restorePage: (id: string) => json<T.Page>('POST', `/pages/${at(id)}/restore`, {}),
    document: (id: string) => json<T.BoardDocument>('GET', `/documents/${at(id)}`),
    saveDocument: (id: string, body: Input<'saveDocument'>) => json<T.BoardDocument>('PUT', `/documents/${at(id)}`, body),
    editDocument: (id: string, body: Input<'documentOp'>) => json<T.BoardDocument>('POST', `/documents/${at(id)}/ops`, body),
    versions: (id: string, bodies = false) => json<T.DocumentVersion[]>('GET', `/documents/${at(id)}/versions${bodies ? '?bodies=1' : ''}`),
    version: (id: string, versionId: string) => json<T.DocumentVersion>('GET', `/documents/${at(id)}/versions/${at(versionId)}`),
    restoreVersion: (id: string, version_id: string) => json<T.BoardDocument>('POST', `/documents/${at(id)}/restore`, { version_id }),

    /** `work` leaves out the spaces kept outside work when no space or project is asked for. */
    tasks: (query: { project?: string; space?: string; include_subtasks?: boolean; status?: string; archived?: boolean; launch?: boolean; blocked?: boolean; work?: boolean } = {}) =>
      json<T.Task[]>('GET', '/tasks', undefined, { query }),
    /** A date in words, read on the day of the server, without saving anything. */
    due: (text: string) => json<DueWords & { today: string }>('GET', '/due', undefined, { query: { text } }),
    life: (query: { space?: string } = {}) => json<T.LifeList>('GET', '/life', undefined, { query }),
    lifeReminders: (since: Date, until: Date) => json<T.LifeReminder[]>('GET', '/life/reminders', undefined, { query: { since: since.toISOString(), until: until.toISOString() } }),
    task: (ref: string, query: { machine?: string } = {}) => json<T.TaskDetail>('GET', `/tasks/${at(ref)}`, undefined, { query }),
    /** With the search by meaning, `similar` has the tasks that look the same. */
    createTask: (body: Input<'createTask'>, key?: string) => json<T.Task & { similar?: T.SimilarTask[]; when?: DueHint }>('POST', '/tasks', body, key ? { key } : {}),
    patchTask: (ref: string, body: Input<'patchTask'>) => json<T.Task & { when?: DueHint }>('PATCH', `/tasks/${at(ref)}`, body),
    startTask: (ref: string, body: Input<'startTask'> = {}) => json<T.Task>('POST', `/tasks/${at(ref)}/start`, body),
    moveTask: (ref: string, body: Input<'moveTask'>) => json<T.Task>('POST', `/tasks/${at(ref)}/move`, body),
    doneTask: (ref: string, body: Input<'closeTask'> = {}) => json<T.Task>('POST', `/tasks/${at(ref)}/done`, body),
    cancelTask: (ref: string, body: Input<'closeTask'> = {}) => json<T.Task>('POST', `/tasks/${at(ref)}/cancel`, body),
    blockTask: (ref: string, body: Input<'blockTask'>) => json<T.Task>('POST', `/tasks/${at(ref)}/block`, body),
    unblockTask: (ref: string, body: Input<'noteOnly'> = {}) => json<T.Task>('POST', `/tasks/${at(ref)}/unblock`, body),
    noteTask: (ref: string, text: string | null) => json<T.Task>('POST', `/tasks/${at(ref)}/note`, { text }),
    convertTask: (ref: string, body: Input<'convertTask'>) => json<T.Task>('POST', `/tasks/${at(ref)}/convert`, body),
    moveToProject: (ref: string, body: Input<'moveToProject'>) => json<T.Task>('POST', `/tasks/${at(ref)}/project`, body),
    moveTasks: (items: Input<'moveTasks'>['items']) => json<T.MovedTasks>('POST', '/tasks/transfer', { items }, { timeoutMs: 60_000 }),
    orderSubtask: (ref: string, body: Input<'orderSubtask'>) => json<T.Task>('POST', `/tasks/${at(ref)}/order`, body),
    archiveTask: (ref: string, body: Input<'noteOnly'> = {}) => json<T.Task>('POST', `/tasks/${at(ref)}/archive`, body),
    restoreTask: (ref: string) => json<T.Task>('POST', `/tasks/${at(ref)}/restore`, {}),

    comments: (target_type: T.CommentTarget, target: string) => json<T.Comment[]>('GET', '/comments', undefined, { query: { target_type, target } }),
    addComment: (body: Input<'createComment'>) => json<T.Comment>('POST', '/comments', body),
    editComment: (id: string, body: string) => json<T.Comment>('PATCH', `/comments/${at(id)}`, { body }),
    archiveComment: (id: string) => json<T.Comment>('POST', `/comments/${at(id)}/archive`, {}),

    upload: async (data: Blob | Uint8Array<ArrayBuffer> | ReadableStream, query: { space: string; name: string; alt?: string; use?: 'logo' }) => {
      const response = await raw('POST', '/api/v1/attachments', { query, body: data, headers: { 'content-type': 'application/octet-stream' }, ...LONG });
      return (await response.json()) as T.Attachment;
    },
    attachment: (id: string) => json<T.Attachment>('GET', `/attachments/${at(id)}`),
    patchAttachment: (id: string, body: Input<'patchAttachment'>) => json<T.Attachment>('PATCH', `/attachments/${at(id)}`, body),
    attachmentText: (id: string) => json<{ attachment: T.Attachment; text: string }>('GET', `/attachments/${at(id)}/text`),
    attachmentContent: (id: string) => raw('GET', `/api/v1/attachments/${at(id)}/content`, LONG),
    signLinks: (body: Input<'signLinks'>) => json<{ id: string; path: string; expires_at: string; attachment: T.Attachment }[]>('POST', '/attachments/links', body),
    storage: () => json<T.StorageState>('GET', '/storage'),

    history: (query: { task?: string; subtasks?: 1; project?: string; before?: number; since?: number; limit?: number } = {}) => json<T.BoardEvent[]>('GET', '/history', undefined, { query }),
    search: (q: string) => json<T.SearchHit[]>('GET', '/search', undefined, { query: { q } }),
    meaning: () => json<T.MeaningState>('GET', '/search/meaning'),
    similarTo: (q: string) => json<T.SimilarTask[]>('GET', '/search/similar', undefined, { query: { q }, timeoutMs: 8000 }),
    addSearchMiss: (body: Input<'searchMiss'>) => json<{ ok: true }>('POST', '/search/misses', body),
    searchMisses: () => json<T.SearchMiss[]>('GET', '/search/misses'),
    readMarks: () => json<{ entity_type: string; entity_id: string; seq: number; at: string }[]>('GET', '/read-marks'),
    setReadMark: (body: Input<'readMark'>) => json<{ ok: true }>('PUT', '/read-marks', body),
    sendCommits: (body: Input<'commits'>) => json<{ added: number }>('POST', '/activity/commits', body),
    heartbeat: (body: Input<'heartbeat'>) => json<T.CollectorState>('POST', '/activity/heartbeat', body),

    fingerprint: () => json<T.Fingerprint>('GET', '/instance/fingerprint', undefined, LONG),
    backupState: () => json<T.BackupState>('GET', '/backups'),
    setPassphrase: (body: Input<'setPassphrase'>) => json<{ ok: true }>('PUT', '/backups/passphrase', body, LONG),
    /** Only answers when it is the right one. */
    checkPassphrase: (passphrase: string) => json<{ ok: true }>('POST', '/backups/passphrase/check', { passphrase }, LONG),
    patchBackups: (body: Input<'patchBackups'>) => json<T.BackupState>('PATCH', '/backups', body),
    /** The other disks of that machine, and what is left where the copies go now. */
    backupDisks: () => json<{ disks: T.BackupDisk[]; free: number | null }>('GET', '/backups/disks'),
    setBackupPlace: (address: string) => json<T.BackupState>('PUT', '/backups/place', { address }, LONG),
    createBackup: () => json<T.BackupResult>('POST', '/backups', {}, LONG),
    verifyBackup: (passphrase?: string) => json<T.BackupVerification>('POST', '/backups/verify', { passphrase }, LONG),
    /** Null while it is not connected. */
    jira: () => json<T.JiraState | null>('GET', '/connections/jira'),
    connectJira: (body: Input<'connectJira'>) => json<T.JiraState>('POST', '/connections/jira', body, LONG),
    setJiraToken: (body: Input<'setJiraToken'>) => json<T.JiraState>('PUT', '/connections/jira/token', body, LONG),
    findJira: (q: string) => json<T.JiraFound[]>('GET', '/connections/jira/search', undefined, { query: { q }, timeoutMs: 8000 }),
    jiraIssue: (key: string) => json<T.JiraIssueView>('GET', `/connections/jira/issues/${encodeURIComponent(key)}`, undefined, LONG),
    jiraComments: (key: string, start: number) => json<T.JiraComments>('GET', `/connections/jira/issues/${encodeURIComponent(key)}/comments`, undefined, { ...LONG, query: { start } }),
    jiraFileLinks: (body: Input<'jiraFileLinks'>) => json<T.JiraFileLink[]>('POST', '/connections/jira/files/links', body, LONG),
    setJiraWrites: (on: boolean) => json<T.JiraState>('PUT', '/connections/jira/writes', { on }),
    setJiraOrder: (order: string[] | null) => json<T.JiraState>('PUT', '/connections/jira/order', { order }, LONG),
    moveJira: (key: string, body: Input<'moveJira'>) => json<T.JiraMove>('POST', `/connections/jira/issues/${encodeURIComponent(key)}/move`, body, LONG),
    readJira: () => json<T.JiraState>('POST', '/connections/jira/read', {}, LONG),
    removeJira: () => json<{ ok: true }>('DELETE', '/connections/jira'),
    /** Only for a moment after removing it. */
    restoreJira: () => json<T.JiraState>('POST', '/connections/jira/restore', {}, LONG),
    /** One file with everything. The name comes in `content-disposition`. */
    singleBackup: (passphrase?: string) => raw('POST', '/api/v1/backups/single', { body: JSON.stringify({ passphrase }), ...LONG }),
    /** The same file, behind an address that works once. With `id` its progress can be seen, and stopped. */
    singleBackupLink: (passphrase?: string) => json<{ id: string; path: string; name: string; size: number }>('POST', '/backups/single/link', { passphrase }, LONG),
    singleBackupState: (id: string) => json<T.SingleState>('GET', `/backups/single/${at(id)}`),
    stopSingleBackup: (id: string) => json<{ ok: true }>('DELETE', `/backups/single/${at(id)}`),
    /** Where the board lives, the other home and whether this one is seen from the other devices. */
    home: () => json<T.HomeInfo>('GET', '/home'),
    /** Makes this home the one that takes changes. Without `alone`, it first asks the other one to give what it has; with `wait`, it does not open when that one does not answer. */
    takeOver: (body: Input<'takeOver'> = {}) => json<T.TakeOver>('POST', '/home/take-over', body, LONG),
    /** Stops looking for the other home, that may not exist anymore, or looks again. */
    homeSearch: (body: Input<'homeSearch'>) => json<T.HomeInfo>('POST', '/home/search', body),
    /** Both homes changed apart: keeps the board of one, and the other one stays whole in a file closed with the passphrase of the copies. */
    homeChoose: (body: Input<'homeChoose'>) => json<T.HomeChoice>('POST', '/home/choose', body, LONG),
    /** Closes this home by hand, when the new one could not tell it. */
    closeHome: (body: Input<'homeClose'> = {}) => json<T.HomeInfo>('POST', '/home/close', body),
    /** What changed in this home and in the other one after the last change both have alike. */
    homeChanges: (after?: number) => json<T.HomeCompare>('GET', `/home/changes${after === undefined ? '' : `?after=${after}`}`),
    /** Finds, checks and keeps the address of this home. */
    homeAddress: (body: Input<'homeAddress'> = {}) => json<{ url: string; visible: boolean }>('POST', '/home/address', body, LONG),
    homeSeen: (body: Input<'homeSeen'>) => json<{ ok: true }>('POST', '/home/seen', body),
    /** Opens a file from `singleBackup` in this server, in place of its board. The board arrives only to be read. */
    restore: async (file: Blob, passphrase?: string) => {
      const response = await raw('POST', '/api/v1/restore', { body: file, headers: copyHeaders(passphrase), ...LONG });
      return (await response.json()) as T.CopyInfo;
    },
    /** Reads the start of a file from `singleBackup`, to know whether it can be restored. */
    checkCopy: async (start: Blob, passphrase?: string) => {
      const response = await raw('POST', '/api/v1/restore/check', { body: start, headers: copyHeaders(passphrase), ...LONG });
      return (await response.json()) as T.CopyInfo;
    },
  };
}
