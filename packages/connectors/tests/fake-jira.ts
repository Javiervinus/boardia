import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { JiraHosts } from '../src/index.ts';

export interface FakeIssue {
  key: string;
  title: string;
  state?: 'new' | 'indeterminate' | 'done';
  status?: string;
  /** The id of its state, which the columns of a board list. */
  statusId?: string;
  due?: string;
  updated?: string;
  subtaskOf?: string;
  epic?: string;
  sprints?: { id: number; name: string; state: string; endDate?: string; boardId?: number }[];
  /** Assigned to someone else. */
  other?: boolean;
  description?: unknown;
  comments?: { id: string; author: string; body: unknown; created?: string }[];
  files?: FakeFile[];
  transitions?: FakeTransition[];
  /** The name of its type, and 1 for an epic. */
  type?: string;
  level?: number;
  /** Who has it. By default Ana, or Paula Mena when it is of someone else. */
  assignee?: string | null;
  created?: string;
  /** Its changes of state, the oldest first. */
  history?: { created: string; from: string; to: string; who?: string }[];
  /** Its pull requests, as the development panel of GitHub gives them. */
  prs?: { id: string; status: 'OPEN' | 'MERGED' | 'DECLINED'; url?: string; lastUpdate?: string }[];
  branch?: boolean;
}

export interface FakeFile {
  id: string;
  filename: string;
  mimeType: string;
  /** What Jira says it weighs. The bytes sent are `content`. */
  size?: number;
  content?: Buffer;
  /** Its small version. By default a few bytes of a PNG. */
  thumb?: Buffer;
  author?: string;
  created?: string;
}

export interface FakeTransition {
  id: string;
  to: { id: string; name: string; state: 'new' | 'indeterminate' | 'done' };
  hasScreen?: boolean;
  required?: boolean;
}

/** How a kind of request fails: with a status, and a wait for a 429. `times` ends it. */
export interface FakeFailure {
  status: number;
  retryAfter?: string;
  times?: number;
}
type Kind = 'issue' | 'transitions' | 'move' | 'comment' | 'content' | 'thumbnail';

/** A small picture, the same for every file. */
export const THUMB_BYTES = Buffer.from('89504e470d0a1a0a', 'hex');

/** A plain text in the format of Atlassian. */
export const adf = (...paragraphs: string[]) => ({ type: 'doc', version: 1, content: paragraphs.map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })) });

export const FAKE = { site: 'acme', email: 'ana@example.com', token: 'fake-jira-key-123' };
const SPRINT = 'customfield_10020';
export const DEV = 'customfield_10000';
const GITHUB = 'oAuth-com.github.integration.production';

/** Answers like Jira to the few questions of the reader, and writes down every request. */
export async function fakeJira(issues: FakeIssue[]) {
  const state = {
    issues,
    page: 100,
    down: false,
    sprints: true,
    /** The site has the development panel. */
    dev: true,
    /** A search gives at most this many changes of each task, as Jira does. */
    changes: 100,
    /** Ask for the detail of pull requests fails. */
    devDown: false,
    email: FAKE.email,
    token: FAKE.token,
    requests: [] as string[],
    boards: {} as Record<number, string[][]>,
    /** The names of the columns of each board. By default «Columna 1», «Columna 2»… */
    boardNames: {} as Record<number, string[]>,
    boardsDenied: false,
    fail: {} as Partial<Record<Kind, FakeFailure>>,
    /** Files answer with a redirect to another address, as Jira does by default. */
    redirectFiles: false,
    /** Files are sent without saying how much they weigh. */
    noLength: false,
    /** The move is done and the connection is cut before the answer. */
    cutAfterMove: false,
    /** Bodies of the requests that write. */
    writes: [] as { path: string; body: string }[],
    /** Runs when a move is done, before answering. */
    afterMove: null as null | (() => void),
  };
  const failing = (kind: Kind) => {
    const failure = state.fail[kind];
    if (!failure) return null;
    if (failure.times !== undefined && --failure.times <= 0) delete state.fail[kind];
    return failure;
  };
  const statusOf = (issue: FakeIssue) => ({ id: issue.statusId ?? '0', name: issue.status ?? issue.state ?? 'new', statusCategory: { key: issue.state ?? 'new' } });
  const attachment = (file: FakeFile) => ({ id: file.id, filename: file.filename, mimeType: file.mimeType, size: file.size ?? file.content?.length ?? 0, created: file.created ?? '2030-01-09T10:00:00.000-0500', author: { displayName: file.author ?? 'Ana' } });
  const idOf = (issue: FakeIssue) => String(10000 + state.issues.indexOf(issue));
  const histories = (issue: FakeIssue) =>
    (issue.history ?? []).map((one, i) => ({ id: String(i + 1), created: one.created, author: { accountId: one.who ?? 'acc-1' }, items: [{ field: 'status', fieldtype: 'jira', fieldId: 'status', from: one.from, fromString: 'x', to: one.to, toString: 'y' }] }));
  const devField = (issue: FakeIssue) => {
    const prs = issue.prs ?? [];
    if (!prs.length && !issue.branch) return null;
    const summary = {
      pullrequest: { overall: { count: prs.length, lastUpdated: null, stateCount: prs.length, state: prs.some((pr) => pr.status === 'OPEN') ? 'OPEN' : (prs[0]?.status ?? 'OPEN'), dataType: 'pullrequest', open: true }, byInstanceType: prs.length ? { [GITHUB]: { count: prs.length, name: 'GitHub' } } : {} },
      branch: { overall: { count: issue.branch ? 1 : 0, lastUpdated: null }, byInstanceType: {} },
    };
    return `{pullrequest={dataType=pullrequest, state=OPEN, stateCount=${prs.length}}, json=${JSON.stringify({ cachedValue: { errors: [], summary }, isStale: true })}}`;
  };
  const server = createServer((request, response) => {
    const url = new URL(request.url!, 'http://fake');
    state.requests.push(`${request.method} ${url.pathname}${url.search}`);
    const send = (status: number, value: unknown) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
    if (state.down) return void send(503, {});
    if (url.pathname === `/site/${FAKE.site}/_edge/tenant_info`) return void send(200, { cloudId: 'cloud-1' });
    if (url.pathname.startsWith('/site/')) return void response.writeHead(200, { 'content-type': 'text/html' }).end('<html>');
    if (request.headers.authorization !== `Basic ${Buffer.from(`${state.email}:${state.token}`).toString('base64')}`) return void send(401, { code: 401, message: 'Unauthorized' });
    const board = /^\/ex\/jira\/cloud-1\/rest\/agile\/1\.0\/board\/(\d+)\/configuration$/.exec(url.pathname)?.[1];
    if (board && request.method === 'GET') {
      if (state.boardsDenied) return void send(403, {});
      const columns = state.boards[Number(board)];
      return void (columns ? send(200, { id: Number(board), columnConfig: { columns: columns.map((ids, i) => ({ name: state.boardNames[Number(board)]?.[i] ?? `Columna ${i + 1}`, statuses: ids.map((id) => ({ id, self: '' })) })) } }) : send(404, {}));
    }
    if (url.pathname === '/ex/jira/cloud-1/rest/dev-status/latest/issue/detail' && request.method === 'GET') {
      if (state.devDown) return void send(500, {});
      const issue = state.issues.find((one) => idOf(one) === url.searchParams.get('issueId'));
      const prs = url.searchParams.get('applicationType') === GITHUB && url.searchParams.get('dataType') === 'pullrequest' ? (issue?.prs ?? []) : [];
      return void send(200, { errors: [], detail: [{ branches: [], pullRequests: prs.map((pr) => ({ id: pr.id, name: 'x', status: pr.status, url: pr.url ?? `https://github.com/acme/web/pull/${pr.id.slice(1)}`, lastUpdate: pr.lastUpdate ?? '2030-01-09T10:00:00.000-0500', author: { name: 'Ana' } })), repositories: [] }] });
    }
    const path = url.pathname.replace('/ex/jira/cloud-1/rest/api/3/', '');
    const changelog = /^issue\/([A-Z][A-Z0-9_]*-\d+)\/changelog$/.exec(path)?.[1];
    if (changelog && request.method === 'GET') {
      const issue = state.issues.find((one) => one.key === changelog);
      if (!issue) return void send(404, {});
      const all = histories(issue);
      const start = Number(url.searchParams.get('startAt') ?? 0);
      const max = Number(url.searchParams.get('maxResults') ?? 100);
      return void send(200, { startAt: start, maxResults: max, total: all.length, isLast: start + max >= all.length, values: all.slice(start, start + max) });
    }
    const issuePath = /^issue\/([A-Z][A-Z0-9_]*-\d+)(?:\/(transitions|comment))?$/.exec(path);
    if (issuePath) {
      const [, key, part] = issuePath;
      const issue = state.issues.find((one) => one.key === key);
      const kind: Kind = part === 'comment' ? 'comment' : part === 'transitions' ? (request.method === 'POST' ? 'move' : 'transitions') : 'issue';
      const failure = failing(kind);
      if (failure) return void response.writeHead(failure.status, { 'content-type': 'application/json', ...(failure.retryAfter && { 'retry-after': failure.retryAfter }) }).end('{}');
      if (!issue) return void send(404, { errorMessages: ['Issue does not exist or you do not have permission to see it.'] });
      if (kind === 'issue' && request.method === 'GET') {
        const wanted = (url.searchParams.get('fields') ?? '').split(',');
        const all: Record<string, unknown> = {
          summary: issue.title,
          status: statusOf(issue),
          description: issue.description ?? null,
          attachment: (issue.files ?? []).map(attachment),
          issuetype: { subtask: !!issue.subtaskOf },
          parent: issue.subtaskOf ? { key: issue.subtaskOf } : undefined,
        };
        return void send(200, { id: '1', key, fields: Object.fromEntries(Object.entries(all).filter(([name]) => wanted.includes(name))) });
      }
      if (kind === 'transitions')
        return void send(200, {
          transitions: (issue.transitions ?? []).map((one) => ({
            id: one.id,
            name: `Pasar a ${one.to.name}`,
            hasScreen: !!one.hasScreen,
            isAvailable: true,
            to: { id: one.to.id, name: one.to.name, statusCategory: { key: one.to.state } },
            fields: one.required ? { resolution: { required: true, name: 'Resolución' } } : {},
          })),
        });
      if (kind === 'move') {
        let body = '';
        request.on('data', (chunk: Buffer) => (body += chunk));
        request.on('end', () => {
          state.writes.push({ path, body });
          const id = (JSON.parse(body) as { transition?: { id?: string } }).transition?.id;
          const transition = issue.transitions?.find((one) => one.id === id);
          if (!transition) return void send(400, { errorMessages: ['Transition id is not valid for this issue.'] });
          // Like Jira: the move is written in the history of the task.
          const at = new Date().toISOString();
          issue.history = [...(issue.history ?? []), { created: at, from: issue.statusId ?? '', to: transition.to.id }];
          Object.assign(issue, { statusId: transition.to.id, status: transition.to.name, state: transition.to.state, updated: at });
          state.afterMove?.();
          if (state.cutAfterMove) return void request.socket.destroy();
          response.writeHead(204).end();
        });
        return;
      }
      if (kind === 'comment') {
        const all = [...(issue.comments ?? [])].reverse();
        const start = Number(url.searchParams.get('startAt') ?? 0);
        const max = Number(url.searchParams.get('maxResults') ?? 50);
        const page = all.slice(start, start + max).map((one) => ({ id: one.id, author: { displayName: one.author }, body: one.body, created: one.created ?? '2030-01-09T10:00:00.000-0500', updated: one.created ?? '2030-01-09T10:00:00.000-0500' }));
        return void send(200, { comments: page, startAt: start, maxResults: max, total: all.length });
      }
      return void send(405, {});
    }
    const fileAsk = /^attachment\/(content|thumbnail)\/(\d+)$/.exec(path);
    if (fileAsk && request.method === 'GET') {
      const kind = fileAsk[1] as 'content' | 'thumbnail';
      const failure = failing(kind);
      if (failure) return void response.writeHead(failure.status, failure.retryAfter ? { 'retry-after': failure.retryAfter } : {}).end();
      const file = state.issues.flatMap((issue) => issue.files ?? []).find((one) => one.id === fileAsk[2]);
      if (!file) return void send(404, {});
      if (state.redirectFiles || url.searchParams.get('redirect') !== 'false') return void response.writeHead(303, { location: 'https://files.example.com/elsewhere' }).end();
      const bytes = kind === 'thumbnail' ? (file.thumb ?? THUMB_BYTES) : (file.content ?? Buffer.alloc(0));
      const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '');
      const type = kind === 'thumbnail' ? 'image/png' : file.mimeType;
      if (range && kind === 'content') {
        const from = Number(range[1]);
        const to = range[2] ? Number(range[2]) : bytes.length - 1;
        const part = bytes.subarray(from, to + 1);
        return void response.writeHead(206, { 'content-type': type, 'content-range': `bytes ${from}-${to}/${bytes.length}`, ...(!state.noLength && { 'content-length': part.length }) }).end(part);
      }
      return void response.writeHead(200, { 'content-type': type, ...(!state.noLength && { 'content-length': bytes.length }) }).end(bytes);
    }
    if (path === 'field')
      return void send(200, [
        { id: 'summary' },
        ...(state.sprints ? [{ id: SPRINT, schema: { custom: 'com.pyxis.greenhopper.jira:gh-sprint' } }] : []),
        ...(state.dev ? [{ id: DEV, schema: { custom: 'com.atlassian.jira.plugins.jira-development-integration-plugin:devsummarycf' } }] : []),
      ]);
    if (path !== 'search/jql' || request.method !== 'GET') return void send(404, {});
    const jql = url.searchParams.get('jql')!;
    const keys = /^key in \((.*)\)$/.exec(jql)?.[1]?.split(',');
    const parents = /^parent in \((.*)\) AND issuetype in subTaskIssueTypes\(\)$/.exec(jql)?.[1]?.split(',');
    // A search by words: every word in the title, the others' tasks too.
    const text = /^text ~ "([^"\\]*)" ORDER BY updated DESC$/.exec(jql)?.[1]?.toLowerCase().split(' ');
    if (jql.startsWith('text ~') && !text) return void send(400, { errorMessages: ['jql'] });
    const found = state.issues.filter((issue) => (text ? text.every((word) => issue.title.toLowerCase().includes(word)) : keys ? keys.includes(issue.key) : parents ? !!issue.subtaskOf && parents.includes(issue.subtaskOf) : !issue.other));
    const start = Number(url.searchParams.get('nextPageToken') ?? 0);
    const wanted = url.searchParams.get('fields')!.split(',');
    const list = found.slice(start, start + Math.min(state.page, Number(url.searchParams.get('maxResults') ?? state.page))).map((issue) => {
      const all: Record<string, unknown> = {
        summary: issue.title,
        status: { id: issue.statusId ?? '0', name: issue.status ?? issue.state ?? 'new', statusCategory: { key: issue.state ?? 'new' } },
        duedate: issue.due ?? null,
        updated: issue.updated ?? '2030-01-10T09:00:00.000-0500',
        created: issue.created ?? '2030-01-01T09:00:00.000-0500',
        issuetype: { subtask: !!issue.subtaskOf, name: issue.type ?? (issue.subtaskOf ? 'Subtarea' : 'Tarea'), hierarchyLevel: issue.level ?? (issue.subtaskOf ? -1 : 0) },
        parent: issue.subtaskOf || issue.epic ? { key: issue.subtaskOf ?? issue.epic } : undefined,
        assignee: issue.assignee === null ? null : { accountId: issue.other ? 'acc-2' : 'acc-1', displayName: issue.assignee ?? (issue.other ? 'Paula Mena' : 'Ana') },
        [SPRINT]: issue.sprints ?? null,
        [DEV]: devField(issue),
      };
      const all2 = histories(issue);
      const changes = url.searchParams.get('expand') === 'changelog' ? { changelog: { startAt: 0, maxResults: state.changes, total: all2.length, histories: all2.reverse().slice(0, state.changes) } } : {};
      return { id: idOf(issue), key: issue.key, fields: Object.fromEntries(Object.entries(all).filter(([name]) => wanted.includes(name))), ...changes };
    });
    const last = start + state.page >= found.length;
    send(200, { issues: list, isLast: last, ...(!last && { nextPageToken: String(start + state.page) }) });
  });
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const hosts: JiraHosts = { site: (name) => `${url}/site/${name}`, api: url };
  return Object.assign(state, { hosts, close: () => new Promise<void>((done) => (server.closeAllConnections(), server.close(() => done()))) });
}
