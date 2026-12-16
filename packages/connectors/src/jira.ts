import { unifyText, visibleText, type JiraComments, type JiraFile, type JiraFound, type JiraIssueView, type JiraCode, type JiraItem, type JiraKind, type JiraSprint, type JiraTarget } from '@task-board/core';
import { filesByName, jiraDoc, type FilesByName } from './jira-doc.ts';

/**
 * Everything asked to Jira goes through here. It reads, and it writes one thing only: a task moved to another
 * state, by `moveJiraIssue`, which builds the address and the body itself.
 */

export interface JiraAccess {
  site: string;
  cloud_id: string;
  email: string;
  token: string;
}

export interface JiraHosts {
  /** Address of a site, which answers its id without a key. */
  site: (name: string) => string;
  /** The only place that receives the key. */
  api: string;
}

export const JIRA: JiraHosts = { site: (name) => `https://${name}.atlassian.net`, api: 'https://api.atlassian.com' };

/**
 * `wait` comes with the seconds Jira asks for; `missing`, when Jira does not find it or does not let the key see it.
 * Only a move gives the last two: `refused`, when Jira says no; `unsure`, when it was sent and no answer came.
 */
export type JiraProblem = 'site' | 'key' | 'down' | 'wait' | 'missing' | 'refused' | 'unsure';

export class JiraError extends Error {
  readonly problem: JiraProblem;
  readonly seconds: number;
  constructor(problem: JiraProblem, seconds = 0) {
    super(`jira: ${problem}`);
    this.name = 'JiraError';
    this.problem = problem;
    this.seconds = seconds;
  }
}

const WAIT_MS = 20_000;
const PAGE = 100;
const MAX_PAGES = 20;
const TITLE = 255;
const DONE_DAYS = 60;
const KEY = /^[A-Z][A-Z0-9_]*-[1-9]\d*$/;
const SPRINT_TYPE = 'com.pyxis.greenhopper.jira:gh-sprint';
const DEV_TYPE = 'com.atlassian.jira.plugins.jira-development-integration-plugin:devsummarycf';
/** A read that Jira asks to wait for is tried once more, when the wait is this short. */
const RETRY_SECONDS = 5;
const COMMENTS = 30;
const FILE_ID = /^[1-9]\d{0,17}$/;
const THUMB = '480';

export const isJiraKey = (key: string) => KEY.test(key);
export const isJiraFileId = (id: string) => FILE_ID.test(id);

/** `acme`, `acme.atlassian.net` or any address inside it. Null for anything else. */
export function jiraSite(text: string): string | null {
  return /^(?:https:\/\/)?([a-z0-9][a-z0-9-]{0,62})(?:\.atlassian\.net(?:[/?#].*)?)?$/.exec(text.trim().toLowerCase())?.[1] ?? null;
}

async function get(url: string, headers: Record<string, string> = {}, wait: AbortSignal = AbortSignal.timeout(WAIT_MS)): Promise<Response> {
  try {
    // A redirect could take the key somewhere else.
    return await fetch(url, { redirect: 'error', signal: wait, headers: { accept: 'application/json', ...headers } });
  } catch {
    throw new JiraError('down');
  }
}

/** Jira says how long in seconds. Without it, a short wait. */
const secondsToWait = (response: Response) => {
  const value = Number(response.headers.get('retry-after'));
  return Number.isFinite(value) && value >= 0 ? Math.ceil(value) : 1;
};
const authorization = (access: JiraAccess) => `Basic ${Buffer.from(`${access.email}:${access.token}`).toString('base64')}`;
const address = (access: JiraAccess, hosts: JiraHosts, family: string, path: string, query: Record<string, string>) =>
  `${hosts.api}/ex/jira/${access.cloud_id}/rest/${family}/${path}?${new URLSearchParams(query)}`;

/** Only the status of an answer that is not the content. */
function refused(response: Response): JiraError {
  if (response.status === 401 || response.status === 403) return new JiraError('key');
  if (response.status === 404) return new JiraError('missing');
  if (response.status === 429) return new JiraError('wait', secondsToWait(response));
  return new JiraError('down');
}

async function answer<T>(response: Response, problem: JiraProblem): Promise<T> {
  try {
    return (await response.json()) as T;
  } catch {
    throw new JiraError(problem);
  }
}

export async function jiraCloudId(site: string, hosts: JiraHosts = JIRA): Promise<string> {
  const response = await get(`${hosts.site(site)}/_edge/tenant_info`);
  if (response.status >= 500 || response.status === 429) throw new JiraError('down');
  if (!response.ok) throw new JiraError('site');
  const { cloudId } = await answer<{ cloudId?: unknown }>(response, 'site');
  if (typeof cloudId !== 'string' || !/^[\w-]{1,100}$/.test(cloudId)) throw new JiraError('site');
  return cloudId;
}

async function ask<T>(access: JiraAccess, hosts: JiraHosts, path: string, query: Record<string, string> = {}, family = 'api/3'): Promise<T> {
  for (let tries = 0; ; tries++) {
    const response = await get(address(access, hosts, family, path, query), { authorization: authorization(access) });
    if (response.ok) return answer<T>(response, 'down');
    const problem = refused(response);
    await response.body?.cancel();
    if (problem.problem !== 'wait' || tries > 0 || problem.seconds > RETRY_SECONDS) throw problem;
    await new Promise((done) => setTimeout(done, problem.seconds * 1000));
  }
}

interface Issue {
  id: string;
  key: string;
  fields: {
    summary?: string | null;
    status?: Status;
    duedate?: string | null;
    updated?: string;
    created?: string;
    issuetype?: { subtask?: boolean; name?: string; hierarchyLevel?: number };
    parent?: { key?: string };
    assignee?: { accountId?: string; displayName?: string } | null;
    description?: unknown;
    attachment?: Attachment[];
  } & Record<string, unknown>;
  changelog?: Changes;
}
interface Changes {
  total?: number;
  histories?: { created?: string; author?: { accountId?: unknown }; items?: { fieldId?: string; field?: string; from?: unknown; to?: unknown }[] }[];
}
interface Status {
  id?: string;
  name?: string;
  statusCategory?: { key?: string };
}
interface Attachment {
  id?: unknown;
  filename?: unknown;
  mimeType?: unknown;
  size?: unknown;
  created?: unknown;
  author?: { displayName?: unknown };
}

/** The fields each site names its own way. Null when the site does not have it. */
export interface JiraFields {
  sprint: string | null;
  /** The summary of the development panel: branches and pull requests. */
  dev: string | null;
}

export async function jiraFields(access: JiraAccess, hosts: JiraHosts = JIRA): Promise<JiraFields> {
  const fields = await ask<{ id: string; schema?: { custom?: string } }[]>(access, hosts, 'field');
  const of = (type: string) => fields.find((field) => field.schema?.custom === type && /^customfield_\d{1,10}$/.test(field.id))?.id ?? null;
  return { sprint: of(SPRINT_TYPE), dev: of(DEV_TYPE) };
}

async function search(access: JiraAccess, hosts: JiraHosts, jql: string, fields: string[], changes = false): Promise<Issue[]> {
  const found: Issue[] = [];
  let next: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const result = await ask<{ issues?: Issue[]; nextPageToken?: string }>(access, hosts, 'search/jql', {
      jql,
      fields: fields.join(),
      maxResults: String(PAGE),
      ...(changes && { expand: 'changelog' }),
      ...(next && { nextPageToken: next }),
    });
    if (!Array.isArray(result.issues)) throw new JiraError('down');
    found.push(...result.issues.filter((issue) => KEY.test(issue.key)));
    next = result.nextPageToken;
    if (!next) break;
  }
  return found;
}

const line = (text: string) => visibleText(unifyText(text).replace(/\s+/g, ' ').trim());
const instant = (text: unknown): string | null => {
  // Jira writes the zone without a colon.
  const at = typeof text === 'string' ? Date.parse(text.replace(/([+-]\d\d)(\d\d)$/, '$1:$2')) : NaN;
  return Number.isNaN(at) ? null : new Date(at).toISOString();
};
const CATEGORY: Record<string, JiraItem['category']> = { new: 'todo', indeterminate: 'doing', done: 'done' };

export interface Board {
  ids: string[][];
  names: string[];
  /** What each column counts as, when the owner gave the order. From the board of Jira, it comes from the place. */
  kinds?: JiraItem['category'][];
}

/** The states in each column of a board, in its order, and their names. Null when the key cannot read it: then the category decides. */
async function boardColumns(access: JiraAccess, hosts: JiraHosts, board: number): Promise<Board | null> {
  try {
    const { columnConfig } = await ask<{ columnConfig?: { columns?: { name?: unknown; statuses?: { id?: unknown }[] }[] } }>(access, hosts, `board/${board}/configuration`, {}, 'agile/1.0');
    const columns = columnConfig?.columns ?? [];
    if (!columns.length) return null;
    return {
      ids: columns.map((column) => (column.statuses ?? []).flatMap((status) => (typeof status.id === 'string' ? [status.id] : []))),
      names: columns.map((column, i) => name(column.name, 80) || String(i + 1)),
    };
  } catch (error) {
    if (error instanceof JiraError) return null;
    throw error;
  }
}

const same = (a: string, b: string) => a.localeCompare(b, 'es', { sensitivity: 'base' }) === 0;

/**
 * The order the owner saved, for a board the key cannot read. Each name is a column with the states of that name. A
 * state he did not put in it goes last among those of its kind: a new «to do» after the first column, a new state in
 * progress before the first done column, a new done one at the end.
 */
export function orderedColumns(order: readonly string[], states: readonly { id: string; name: string; category: JiraItem['category'] }[]): Board | null {
  const names: string[] = [];
  for (const one of order.map((x) => name(x, 80))) if (one && !names.some((x) => same(x, one))) names.push(one);
  if (!names.length) return null;
  const ids: string[][] = names.map(() => []);
  const kind = (i: number): JiraItem['category'] => (i === 0 ? 'todo' : i === names.length - 1 ? 'done' : 'doing');
  const unknown: { name: string; category: JiraItem['category']; ids: string[] }[] = [];
  for (const state of states) {
    if (!state.name || !state.id) continue;
    const at = names.findIndex((x) => same(x, state.name));
    if (at >= 0) {
      if (!ids[at]!.includes(state.id)) ids[at]!.push(state.id);
      continue;
    }
    const found = unknown.find((x) => same(x.name, state.name));
    if (found) found.ids.includes(state.id) || found.ids.push(state.id);
    else unknown.push({ name: state.name, category: state.category, ids: [state.id] });
  }
  const columns = names.map((one, i) => ({ name: one, category: kind(i), ids: ids[i]! }));
  for (const extra of unknown) {
    const rank = { todo: 0, doing: 1, done: 2 }[extra.category];
    let at = columns.length;
    for (let i = columns.length - 1; i >= 0; i--) {
      if ({ todo: 0, doing: 1, done: 2 }[columns[i]!.category] <= rank) {
        at = i + 1;
        break;
      }
      at = i;
    }
    columns.splice(at, 0, extra);
  }
  // As when Jira does not tell its board: a column in the middle with no task is not shown. The first and the last stay.
  const shown = columns.filter((x, i) => x.ids.length || i === 0 || i === columns.length - 1);
  return { ids: shown.map((x) => x.ids), names: shown.map((x) => x.name), kinds: shown.map((x) => x.category) };
}

const columnOf = (id: string | undefined, columns: string[][] | null | undefined) => (id && columns ? columns.findIndex((ids) => ids.includes(id)) : -1);

/**
 * A company may give «to do» to columns well past the first one. With the board known, the first column is to do, a
 * finished state is done and everything between is in progress.
 */
function placed(status: Issue['fields']['status'], columns: string[][] | null | undefined, kinds?: JiraItem['category'][]): JiraItem['category'] {
  const own = CATEGORY[status?.statusCategory?.key ?? ''] ?? 'todo';
  const at = own === 'done' ? -1 : columnOf(status?.id, columns);
  return at < 0 ? own : (kinds?.[at] ?? (at === 0 ? 'todo' : 'doing'));
}

function kindOf(type: Issue['fields']['issuetype']): JiraKind {
  if (type?.subtask) return 'sub';
  if ((type?.hierarchyLevel ?? 0) >= 1) return 'epic';
  const named = (type?.name ?? '').toLowerCase();
  return /bug|error|fallo|defect/.test(named) ? 'bug' : /story|historia/.test(named) ? 'story' : 'task';
}

/**
 * What a reading learns that only changes when the task does. It lives in memory, so a restart asks again once.
 * Days in a column need the whole history of a task only when Jira cut it short; the number of a pull request needs a
 * question of its own, only when the development panel changed.
 */
export interface JiraMemory {
  since: Map<string, { updated: string; since: string }>;
  code: Map<string, { mark: string; code: JiraCode | null }>;
}
export const jiraMemory = (): JiraMemory => ({ since: new Map(), code: new Map() });
const MEMORY = 2000;
const remember = <T>(map: Map<string, T>, key: string, value: T) => {
  map.delete(key);
  map.set(key, value);
  if (map.size > MEMORY) map.delete(map.keys().next().value!);
};

/** The app offers to undo a move for some seconds; the way back to Jira can take a while more. */
const UNDO_TIME = 60_000;

/** The newest change of state that came from another column; without one, when the task was made. */
async function sinceOf(access: JiraAccess, hosts: JiraHosts, issue: Issue, columns: string[][] | null | undefined, memory: JiraMemory): Promise<string> {
  const made = instant(issue.fields.created) ?? instant(issue.fields.updated) ?? new Date(0).toISOString();
  const updated = issue.fields.updated ?? '';
  let { histories = [], total } = issue.changelog ?? {};
  const cut = Number.isSafeInteger(total) && (total as number) > histories.length;
  const kept = memory.since.get(issue.key);
  if (cut && kept?.updated === updated) return kept.since;
  if (cut) {
    // The page of the search came short: the last page of the whole history has the newest changes.
    const last = Math.max(0, (total as number) - PAGE);
    const page = await ask<{ values?: Changes['histories'] }>(access, hosts, `issue/${issue.key}/changelog`, { startAt: String(last), maxResults: String(PAGE) }).catch((error: unknown) => {
      if (error instanceof JiraError) return null;
      throw error;
    });
    if (page && Array.isArray(page.values)) histories = page.values;
  }
  const here = columnOf(issue.fields.status?.id, columns);
  const all = histories
    .flatMap((history) => {
      const at = instant(history?.created);
      const who = typeof history?.author?.accountId === 'string' ? history.author.accountId : '';
      const moves = (history?.items ?? []).filter((item) => (item?.fieldId ?? item?.field) === 'status');
      return at ? moves.map((item) => ({ at, who, from: typeof item.from === 'string' ? item.from : '', to: typeof item.to === 'string' ? item.to : '' })) : [];
    })
    .sort((a, b) => a.at.localeCompare(b.at));
  // A move and its undo are no move: the same person took it back to the same state right after.
  const changes: typeof all = [];
  for (const change of all) {
    const last = changes.at(-1);
    if (last && change.who && last.who === change.who && last.from === change.to && last.to === change.from && Date.parse(change.at) - Date.parse(last.at) <= UNDO_TIME) changes.pop();
    else changes.push(change);
  }
  changes.reverse();
  // Between two states of the same column it is still in the same place.
  const found = changes.find((change) => here < 0 || columnOf(change.from, columns) !== here)?.at ?? made;
  if (cut) remember(memory.since, issue.key, { updated, since: found });
  return found;
}

interface DevSummary {
  pullrequest?: { overall?: { count?: unknown; state?: unknown; lastUpdated?: unknown }; byInstanceType?: Record<string, unknown> };
  branch?: { overall?: { count?: unknown; lastUpdated?: unknown } };
}
/** The field comes as text, with the summary written as JSON inside it. */
function devSummary(field: unknown): DevSummary | null {
  if (typeof field !== 'string') return null;
  const at = field.indexOf('json=');
  if (at < 0) return null;
  try {
    const { cachedValue } = JSON.parse(field.slice(at + 5, -1)) as { cachedValue?: { summary?: DevSummary } };
    return cachedValue?.summary ?? null;
  } catch {
    return null;
  }
}
const PR_STATE: Record<string, 'open' | 'merged' | 'declined'> = { OPEN: 'open', MERGED: 'merged', DECLINED: 'declined' };
const count = (value: unknown) => (Number.isSafeInteger(value) && (value as number) > 0 ? (value as number) : 0);

/** The pull request that says the most: an open one, else the newest. Only its number, state and address. */
async function pullRequest(access: JiraAccess, hosts: JiraHosts, issue: Issue, apps: string[]): Promise<{ number: number | null; state: 'open' | 'merged' | 'declined'; url: string | null } | null> {
  const found: { number: number | null; state: 'open' | 'merged' | 'declined'; url: string | null; at: string }[] = [];
  for (const app of apps.filter((one) => /^[\w.-]{1,100}$/.test(one)).slice(0, 3)) {
    const page = await ask<{ detail?: { pullRequests?: { id?: unknown; status?: unknown; url?: unknown; lastUpdate?: unknown }[] }[] }>(access, hosts, 'latest/issue/detail', { issueId: issue.id, applicationType: app, dataType: 'pullrequest' }, 'dev-status').catch(
      (error: unknown) => {
        if (error instanceof JiraError) return null;
        throw error;
      },
    );
    for (const pr of (page?.detail ?? []).flatMap((one) => one?.pullRequests ?? [])) {
      const state = PR_STATE[String(pr?.status)];
      if (!state) continue;
      const number = /^#?([1-9]\d{0,8})$/.exec(String(pr.id ?? ''))?.[1];
      const url = typeof pr.url === 'string' && /^https:\/\/[^\s/?#]+\/[^\s]{1,400}$/.test(pr.url) ? pr.url : null;
      found.push({ number: number ? Number(number) : null, state, url, at: String(pr.lastUpdate ?? '') });
    }
  }
  const best = found.sort((a, b) => Number(b.state === 'open') - Number(a.state === 'open') || b.at.localeCompare(a.at))[0];
  return best ? { number: best.number, state: best.state, url: best.url } : null;
}

async function codeOf(access: JiraAccess, hosts: JiraHosts, issue: Issue, field: string | null, memory: JiraMemory): Promise<JiraCode | null> {
  const summary = field ? devSummary(issue.fields[field]) : null;
  const prs = count(summary?.pullrequest?.overall?.count);
  const branch = count(summary?.branch?.overall?.count) > 0;
  if (!prs) return branch ? { pr: null, branch } : null;
  const mark = JSON.stringify([summary!.pullrequest, branch]);
  const kept = memory.code.get(issue.key);
  if (kept?.mark === mark) return kept.code;
  const state = PR_STATE[String(summary!.pullrequest!.overall!.state)] ?? 'open';
  const found = /^\d{1,18}$/.test(issue.id) ? await pullRequest(access, hosts, issue, Object.keys(summary!.pullrequest!.byInstanceType ?? {})) : null;
  const code = { pr: found ?? { number: null, state, url: null }, branch };
  // Without the detail it asks again next time.
  if (found) remember(memory.code, issue.key, { mark, code });
  return code;
}

/**
 * What is assigned to the owner of the key, and around it: the parent of each of his subtasks and the subtasks of
 * each of his tasks in a sprint, also when they are of someone else. Of what is done, only what belongs to a sprint
 * in progress.
 */
export async function readJira(
  access: JiraAccess,
  fields: JiraFields,
  hosts: JiraHosts = JIRA,
  memory: JiraMemory = jiraMemory(),
  order: readonly string[] | null = null,
): Promise<{ sprints: JiraSprint[]; items: JiraItem[]; columns: Record<string, string[][]>; column_names: Record<string, string[]> }> {
  const sprints = new Map<string, JiraSprint>();
  const boards = new Map<string, number>();
  const sprintField = fields.sprint;
  const sprintOf = (issue: Issue | undefined): string | null => {
    const list = sprintField && issue?.fields[sprintField];
    const active = Array.isArray(list) ? (list as { id?: number; name?: string; state?: string; endDate?: string; boardId?: unknown }[]).find((sprint) => sprint?.state === 'active') : undefined;
    if (!active) return null;
    const id = String(active.id);
    sprints.set(id, { id, name: line(String(active.name ?? '')), ends_at: instant(active.endDate) });
    if (Number.isSafeInteger(active.boardId) && (active.boardId as number) > 0) boards.set(id, active.boardId as number);
    return id;
  };

  const wanted = ['summary', 'status', 'duedate', 'updated', 'created', 'issuetype', 'parent', 'assignee', ...(sprintField ? [sprintField] : []), ...(fields.dev ? [fields.dev] : [])];
  const issues = await search(access, hosts, `assignee = currentUser() AND (statusCategory != Done OR updated >= -${DONE_DAYS}d) ORDER BY updated DESC`, wanted, true);
  const mine = new Set(issues.map((issue) => issue.key));
  const byKey = new Map(issues.map((issue) => [issue.key, issue]));
  const parentOf = ({ fields }: Issue) => (fields.issuetype?.subtask && fields.parent?.key && KEY.test(fields.parent.key) ? fields.parent.key : null);
  const more = async (jql: (keys: string) => string, keys: string[]) => {
    for (let i = 0; i < keys.length; i += PAGE) for (const issue of await search(access, hosts, jql(keys.slice(i, i + PAGE).join()), wanted, true)) if (!byKey.has(issue.key)) byKey.set(issue.key, issue);
  };

  // The parent of a subtask may be of someone else: it gives the sprint, and the row the subtask goes in.
  await more((keys) => `key in (${keys})`, [...new Set(issues.flatMap((issue) => parentOf(issue) ?? []))].filter((key) => !byKey.has(key)));
  const sprintAt = (issue: Issue): string | null => {
    const parent_key = parentOf(issue);
    return sprintOf(issue) ?? (parent_key ? sprintOf(byKey.get(parent_key)) : null);
  };
  // Every subtask of a task in a sprint, for «1 of 3 done». Only subtasks: in some sites the parent of a task is its epic.
  const tops = [...byKey.values()].filter((issue) => !parentOf(issue) && sprintAt(issue) && (mine.has(issue.key) || [...mine].some((key) => parentOf(byKey.get(key)!) === issue.key)));
  await more((keys) => `parent in (${keys}) AND issuetype in subTaskIssueTypes()`, tops.map((issue) => issue.key));

  const boardOf = new Map<number, Board | null>();
  for (const board of new Set(boards.values())) boardOf.set(board, await boardColumns(access, hosts, board));
  // The board of Jira, when the key reads it, is the one that says. Without it, the order the owner saved.
  const saved = order?.length
    ? orderedColumns(
        order,
        [...byKey.values()].map(({ fields: { status } }) => ({ id: typeof status?.id === 'string' ? status.id : '', name: line(status?.name ?? ''), category: CATEGORY[status?.statusCategory?.key ?? ''] ?? 'todo' })),
      )
    : null;
  const columnsOf = (sprint: string | null) => {
    const board = sprint ? boards.get(sprint) : undefined;
    return (board !== undefined && boardOf.get(board)) || saved;
  };

  const items: JiraItem[] = [];
  for (const issue of byKey.values()) {
    const { summary, status, duedate, updated, issuetype, assignee } = issue.fields;
    const parent_key = parentOf(issue);
    const sprint = sprintAt(issue);
    const board = columnsOf(sprint);
    const category = placed(status, board?.ids, board?.kinds);
    if (category === 'done' && !sprint) continue;
    // Someone else's parent stays even when it is done: its row holds his subtasks.
    if (!mine.has(issue.key) && !sprint) continue;
    const column = columnOf(status?.id, board?.ids);
    items.push({
      key: issue.key,
      title: [...line(summary ?? '')].slice(0, TITLE).join('') || issue.key,
      url: `${JIRA.site(access.site)}/browse/${issue.key}`,
      status: line(status?.name ?? ''),
      category,
      due_date: duedate && /^\d{4}-\d\d-\d\d$/.test(duedate) ? duedate : null,
      updated_at: instant(updated) ?? new Date(0).toISOString(),
      parent_key,
      sprint,
      status_id: typeof status?.id === 'string' && /^\d{1,18}$/.test(status.id) ? status.id : '',
      column: column < 0 ? null : column,
      type: { kind: kindOf(issuetype), name: name(issuetype?.name, 60) },
      assignee: name(assignee?.displayName, 200) || null,
      mine: mine.has(issue.key),
      since: await sinceOf(access, hosts, issue, board?.ids, memory),
      code: await codeOf(access, hosts, issue, fields.dev, memory),
    });
  }
  const known = [...sprints.keys()].flatMap((sprint) => {
    const found = columnsOf(sprint);
    return found ? [[sprint, found] as const] : [];
  });
  return {
    sprints: [...sprints.values()].sort((a, b) => (a.ends_at ?? '9').localeCompare(b.ends_at ?? '9') || a.name.localeCompare(b.name)),
    items,
    columns: Object.fromEntries(known.map(([sprint, board]) => [sprint, board.ids])),
    column_names: Object.fromEntries(known.map(([sprint, board]) => [sprint, board.names])),
  };
}

const name = (text: unknown, max = 255) => (typeof text === 'string' ? [...line(text)].slice(0, max).join('') : '');
const IMAGES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
export const isJiraImage = (mime: string) => IMAGES.has(mime);

function files(list: unknown): JiraFile[] {
  return (Array.isArray(list) ? (list as Attachment[]) : []).flatMap((file) => {
    const id = String(file?.id ?? '');
    const size = Number(file?.size);
    if (!FILE_ID.test(id) || !Number.isSafeInteger(size) || size < 0) return [];
    const mime = typeof file.mimeType === 'string' && /^[\w.+-]+\/[\w.+-]+$/.test(file.mimeType) ? file.mimeType.toLowerCase() : 'application/octet-stream';
    return [{ id, name: name(file.filename) || id, mime, size, created_at: instant(file.created), author: name(file.author?.displayName, 200), image: isJiraImage(mime) }];
  });
}

/** The files of a task, as Jira lists them now. */
export async function readJiraFiles(access: JiraAccess, key: string, hosts: JiraHosts = JIRA): Promise<JiraFile[]> {
  if (!KEY.test(key)) throw new JiraError('missing');
  const issue = await ask<Issue>(access, hosts, `issue/${key}`, { fields: 'attachment' });
  return files(issue.fields?.attachment);
}

/** One page of comments, the newest first. */
export async function readJiraComments(access: JiraAccess, key: string, start: number, known: FilesByName, hosts: JiraHosts = JIRA): Promise<JiraComments> {
  if (!KEY.test(key) || !Number.isSafeInteger(start) || start < 0) throw new JiraError('missing');
  const page = await ask<{ comments?: { id?: unknown; author?: { displayName?: unknown }; body?: unknown; created?: unknown; updated?: unknown }[]; total?: unknown }>(access, hosts, `issue/${key}/comment`, {
    orderBy: '-created',
    startAt: String(start),
    maxResults: String(COMMENTS),
  });
  const list = Array.isArray(page.comments) ? page.comments : [];
  const comments = list.flatMap((comment) => {
    const id = String(comment?.id ?? '');
    return /^\d{1,18}$/.test(id) ? [{ id, author: name(comment.author?.displayName, 200), created_at: instant(comment.created), updated_at: instant(comment.updated), body: jiraDoc(comment.body, known) }] : [];
  });
  const total = Number.isSafeInteger(page.total) ? (page.total as number) : start + list.length;
  const after = start + list.length;
  return { comments, total, next: list.length > 0 && after < total ? after : null };
}

/** Where the task can go now. In the order of the columns when they are known. */
export async function readJiraTargets(access: JiraAccess, key: string, columns: string[][] | null, hosts: JiraHosts = JIRA): Promise<JiraTarget[]> {
  if (!KEY.test(key)) throw new JiraError('missing');
  const { transitions } = await ask<{ transitions?: { id?: unknown; hasScreen?: unknown; isAvailable?: unknown; to?: Status; fields?: Record<string, { required?: unknown }> }[] }>(access, hosts, `issue/${key}/transitions`, {
    expand: 'transitions.fields',
  });
  const targets = (Array.isArray(transitions) ? transitions : []).flatMap((transition): JiraTarget[] => {
    const id = String(transition?.id ?? '');
    const status = transition.to;
    if (!/^\d{1,10}$/.test(id) || typeof status?.id !== 'string' || !/^\d{1,18}$/.test(status.id) || transition.isAvailable === false) return [];
    const asks = Object.values(transition.fields ?? {}).some((field) => field?.required === true);
    // Counted by its column, as the task once there: «Avanzado» or «En Dev» are in progress even when Jira calls them to do.
    return [{ transition: id, status: status.id, name: line(status.name ?? '') || status.id, category: placed(status, columns), in_jira: transition.hasScreen === true || asks }];
  });
  const at = (target: JiraTarget) => {
    const found = columns?.findIndex((ids) => ids.includes(target.status)) ?? -1;
    return found < 0 ? Infinity : found;
  };
  return targets.map((target, i) => ({ target, i })).sort((a, b) => at(a.target) - at(b.target) || a.i - b.i).map(({ target }) => target);
}

/** A task as it is right now: its state, where it can go, its text, its files and its newest comments. */
export async function readJiraIssue(access: JiraAccess, key: string, columns: string[][] | null, hosts: JiraHosts = JIRA): Promise<JiraIssueView> {
  if (!KEY.test(key)) throw new JiraError('missing');
  const [issue, targets] = await Promise.all([
    ask<Issue>(access, hosts, `issue/${key}`, { fields: 'summary,status,description,attachment,issuetype,parent' }),
    readJiraTargets(access, key, columns, hosts),
  ]);
  const list = files(issue.fields?.attachment);
  const known = filesByName(list);
  const comments = await readJiraComments(access, key, 0, known, hosts);
  const { summary, status, description, issuetype, parent } = issue.fields ?? {};
  const statusId = typeof status?.id === 'string' ? status.id : '';
  return {
    key,
    url: `${JIRA.site(access.site)}/browse/${key}`,
    title: name(summary) || key,
    status: { id: statusId, name: line(status?.name ?? ''), category: placed(status, columns) },
    parent_key: issuetype?.subtask && parent?.key && KEY.test(parent.key) ? parent.key : null,
    targets,
    description: description ? jiraDoc(description, known) : null,
    files: list,
    comments,
    read_at: new Date().toISOString(),
  };
}

/** A search waits less than a reading: the screen shows what the board has meanwhile. */
const FIND_MS = 6000;
const FOUND = 5;

/**
 * Tasks of Jira that have these words, the latest first, among those the key can see. A read, asked once: the words
 * go in the text of a JQL string, with what Jira would take for an operator left out.
 */
export async function findJiraIssues(access: JiraAccess, text: string, hosts: JiraHosts = JIRA): Promise<JiraFound[]> {
  const words = text.replace(/[\\"'+\-&|!(){}[\]^~*?:/]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);
  if (words.length < 2) return [];
  const query = { jql: `text ~ "${words}" ORDER BY updated DESC`, fields: 'summary,status,issuetype', maxResults: String(FOUND) };
  const response = await get(address(access, hosts, 'api/3', 'search/jql', query), { authorization: authorization(access) }, AbortSignal.timeout(FIND_MS));
  if (!response.ok) {
    const problem = refused(response);
    await response.body?.cancel();
    // JQL that Jira does not take finds nothing: the words were not for it.
    if (response.status === 400) return [];
    throw problem;
  }
  const { issues } = await answer<{ issues?: Issue[] }>(response, 'down');
  if (!Array.isArray(issues)) throw new JiraError('down');
  return issues
    .filter((issue) => KEY.test(issue.key))
    .slice(0, FOUND)
    .map(({ key, fields: { summary, status, issuetype } }) => ({
      key,
      title: [...line(summary ?? '')].slice(0, TITLE).join('') || key,
      url: `${JIRA.site(access.site)}/browse/${key}`,
      status: line(status?.name ?? ''),
      category: CATEGORY[status?.statusCategory?.key ?? ''] ?? 'todo',
      type: { kind: kindOf(issuetype), name: name(issuetype?.name, 60) },
    }));
}

/** The state of a task now, and nothing else of it. */
export async function readJiraStatus(access: JiraAccess, key: string, hosts: JiraHosts = JIRA): Promise<{ id: string; name: string }> {
  if (!KEY.test(key)) throw new JiraError('missing');
  const { fields } = await ask<Issue>(access, hosts, `issue/${key}`, { fields: 'status' });
  const status = fields?.status;
  if (typeof status?.id !== 'string') throw new JiraError('down');
  return { id: status.id, name: line(status.name ?? '') };
}

/**
 * The only write: the task goes through one transition. Never tried again: what to do after a failure is decided by
 * whoever asked, after reading again.
 */
export async function moveJiraIssue(access: JiraAccess, key: string, transition: string, hosts: JiraHosts = JIRA): Promise<void> {
  if (!KEY.test(key) || !/^\d{1,10}$/.test(transition)) throw new JiraError('refused');
  let response: Response;
  try {
    response = await fetch(address(access, hosts, 'api/3', `issue/${key}/transitions`, {}), {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(WAIT_MS),
      headers: { authorization: authorization(access), accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ transition: { id: transition } }),
    });
  } catch {
    throw new JiraError('unsure');
  }
  await response.body?.cancel();
  if (response.status === 204 || response.status === 200) return;
  if (response.status === 401 || response.status === 403 || response.status === 404 || response.status === 429) throw refused(response);
  if (response.status >= 400 && response.status < 500) throw new JiraError('refused');
  throw new JiraError('unsure');
}

export type JiraFileMode = 'view' | 'thumb' | 'save';

/** The bytes of a file, asked so that Jira gives them right there instead of sending elsewhere. */
export async function readJiraFile(access: JiraAccess, id: string, mode: JiraFileMode, range: string | undefined, hosts: JiraHosts = JIRA, stop?: AbortSignal): Promise<Response> {
  if (!FILE_ID.test(id)) throw new JiraError('missing');
  const thumb = mode === 'thumb';
  const url = address(access, hosts, 'api/3', `attachment/${thumb ? 'thumbnail' : 'content'}/${id}`, { redirect: 'false', ...(thumb && { width: THUMB, height: THUMB }) });
  const headers: Record<string, string> = { authorization: authorization(access), accept: '*/*' };
  if (range && !thumb && /^bytes=\d{0,15}-\d{0,15}$/.test(range)) headers.range = range;
  const response = await get(url, headers, AbortSignal.any([AbortSignal.timeout(WAIT_MS), ...(stop ? [stop] : [])]));
  if (response.status === 200 || response.status === 206) return response;
  await response.body?.cancel();
  throw refused(response);
}
