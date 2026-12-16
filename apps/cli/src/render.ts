import {
  BRAND, isOpen, lateText, ORIGINS, t, tn, whenText,
  type ApiClient, type Attachment, type BackupState, type HomeInfo, type BoardDocument, type BoardEvent, type CollectorState, type Comment, type JiraItem, type JiraState, type LaunchView, type LeftState, type LifeList, type Origin, type Project, type ProjectDetail, type ProjectOverview, type Task, type TaskDetail, type TaskRef,
} from '@task-board/core';

const cmd = BRAND.command;
const PAGE_START = 3000;
const LAST_COMMENTS = 5;

export function age(at: string, now = Date.now()): string {
  const minutes = Math.floor((now - Date.parse(at)) / 60_000);
  if (minutes < 1) return t('age.now');
  if (minutes < 60) return t('age.minutes', { n: minutes });
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? t('age.hours', { n: hours }) : tn('age.days', Math.floor(hours / 24));
}

export function size(bytes: number): string {
  for (const [unit, factor] of [['GB', 1e9], ['MB', 1e6], ['KB', 1e3]] as const) if (bytes >= factor) return `${(bytes / factor).toFixed(bytes >= 10 * factor ? 0 : 1).replace('.', ',')} ${unit}`;
  return `${bytes} B`;
}

/** Text that someone wrote on the board always goes behind a mark, so it never looks like an instruction of the command. */
export const quote = (text: string): string => text.trimEnd().split('\n').map((line) => `> ${line}`.trimEnd()).join('\n');

const blocks = (...parts: (string | false | null | undefined)[]): string => parts.filter(Boolean).join('\n\n');
const lines = (...parts: (string | false | null | undefined)[]): string => parts.filter(Boolean).join('\n');

/** The tasks of a project filled by another tool are not in the board. */
const elsewhere = ({ origin }: Project): string => (origin === 'local' ? '' : t('show.external', { tool: ORIGINS[origin as Origin] ?? origin, cmd }));

export function left(state: LeftState, from: TaskRef | null = null, nothing = ''): string {
  const note = (x: { text: string; author: { name: string }; at: string }) => lines(from && t('show.from', { key: from.key, title: from.title }), quote(t('show.note', { text: x.text, author: x.author.name, age: age(x.at) })));
  if (state.state === 'current') return note(state.note);
  if (state.state === 'stale') return lines(note(state.note), tn('show.stale', state.commits_after, { title: state.last_commit.title, age: age(state.last_commit.at) }));
  if (state.state === 'observed') return t(`show.observed.${state.last.kind}`, { title: state.last.title ?? '', age: age(state.last.at) });
  return nothing || t('show.nodata');
}

function blocked({ block, unblocked }: Task): string {
  if (!block) return unblocked?.by_key ? t('show.unblocked', { age: age(unblocked.at), key: unblocked.by_key }) : '';
  const by = block.by_hidden ? t('show.blocked.hidden') : block.by && t(block.by.state === 'open' ? 'show.blocked.by' : `show.blocked.${block.by.state}`, { key: block.by.key, title: block.by.title });
  return t('show.blocked', { age: age(block.since), what: [block.reason, by].filter(Boolean).join('; ') });
}

const taskFacts = (task: Task): string =>
  [
    task.status,
    task.for_launch && t('show.launch'),
    task.due_date && t('show.due', { date: task.due_date }),
    task.subtasks.total > 0 && t('show.progress', task.subtasks),
    ...task.labels.map((label) => label.name),
    task.archived_at && t('show.archived'),
  ].filter(Boolean).join(', ');

export const taskLine = (task: Task): string => `${task.parent ? '  ' : ''}- ${task.key} ${task.title} (${taskFacts(task)})`;

const taskNotes = (task: Task): string => lines(taskLine(task), task.block && `  ${blocked(task)}`, task.note && `  > ${task.note.text} (${task.note.author.name}, ${age(task.note.at)})`);

export function taskList(tasks: Task[]): string {
  return tasks.map(taskNotes).join('\n') || t('show.none');
}

/** The list of Vida by date. Each task says when it falls due, said from today. */
export function lifeList({ today, groups }: LifeList): string {
  const when = (task: Task) => (!task.due_date || task.closed_at ? '' : ` · ${task.due_date < today ? lateText(task.due_date, today) : whenText(task.due_date, today)}`);
  const parts = groups.filter((x) => x.tasks.length).map((x) => lines(`## ${t(`show.life.${x.group}`)}`, ...x.tasks.map((task) => `- ${task.key} ${task.title}${when(task)}`)));
  return parts.join('\n\n') || t('show.none');
}

/** Subtasks right after their parent. */
function family(tasks: Task[]): Task[] {
  const ids = new Set(tasks.map((task) => task.id));
  return tasks.filter((task) => !task.parent || !ids.has(task.parent.id)).flatMap((task) => [task, ...tasks.filter((sub) => sub.parent?.id === task.id)]);
}

export const attachmentLine = (file: Attachment): string =>
  `- ${t('show.attachment', { id: file.id, kind: file.kind, size: size(file.size), author: file.author.name, alt: file.alt, name: file.name })}${file.has_scripts ? ` [${t('show.scripts')}]` : ''}`;

export const commentText = (comment: Comment): string => lines(`${comment.author.name}, ${age(comment.created_at)}:`, quote(comment.body));

/** Everything needed to pick a task up again. Reading it changes nothing. */
export function taskDetail({ task, left: state, description, subtasks, comments, attachments, repos, commits }: TaskDetail): string {
  const last = comments.slice(-LAST_COMMENTS);
  return blocks(
    lines(`# ${task.key} ${task.title}`, taskFacts(task), task.parent && t('show.parent', { key: task.parent.key, title: task.parent.title, status: t(`status.${task.parent.category === 'backlog' ? 'todo' : task.parent.category}`) }), blocked(task), task.evidence && t('show.evidence', { text: task.evidence })),
    t('show.data'),
    lines(`## ${t('show.left')}`, left(state)),
    subtasks.length > 0 && lines(`## ${t('show.subtasks', task.subtasks)}`, ...subtasks.map((sub) => taskNotes({ ...sub, parent: null }))),
    description.body && lines(`## ${t('show.description', { version: description.version, author: description.updated_by.name, age: age(description.updated_at) })}`, quote(description.body)),
    last.length > 0 && lines(`## ${t('show.comments')}`, comments.length > last.length && t('show.comments.more', { n: comments.length - last.length, cmd, key: task.key }), ...last.map(commentText)),
    attachments.length > 0 && lines(`## ${t('show.attachments', { cmd })}`, ...attachments.map(attachmentLine)),
    commits.length > 0 && lines(`## ${t('show.commits')}`, ...commits.map((commit) => `- ${commit.sha.slice(0, 8)} ${commit.title} (${age(commit.at)})`)),
    repos.length ? repos.map((repo) => t('show.repo', { path: repo.path })).join('\n') : t('show.repo.none'),
  );
}

const facts = ({ project }: ProjectOverview) => [project.summary && `${t('opt.summary')}: ${project.summary}`, project.audience && `${t('opt.audience')}: ${project.audience}`, project.goal && `${t('opt.goal')}: ${project.goal}`];
const counts = (x: ProjectOverview) => lines(t('show.counts', x.counts), x.launch.total > 0 && t('show.launch.counts', x.launch));

export function context(detail: ProjectDetail, page: BoardDocument | null, tasks: Task[]): string {
  const { project } = detail;
  const open = family(tasks.filter((task) => isOpen(task.category)));
  const body = page?.body ?? '';
  const headings = [...body.slice(PAGE_START).matchAll(/^#{1,6} (.+)$/gm)].map((match) => match[1]).join(', ');
  return blocks(
    lines(`# ${project.key} ${project.name}`, ...facts(detail), counts(detail)),
    t('show.data'),
    lines(`## ${t('show.left')}`, left(detail.left, detail.left_task, elsewhere(detail.project))),
    lines(`## ${t('show.open')}`, open.length ? taskList(open) : t('show.open.none')),
    page && body && lines(`## ${pageTitle(t('page.home'), page)}`, quote(body.slice(0, PAGE_START)), body.length > PAGE_START && t('show.page.more', { cmd, key: project.key, headings })),
    t('show.rule', { cmd }),
  );
}

const pageTitle = (title: string, page: BoardDocument) => t('show.page', { title, version: page.version, author: page.updated_by.name, age: age(page.updated_at) });

export const pageText = (title: string, page: BoardDocument): string => blocks(lines(`# ${pageTitle(title, page)}`, page.locked && t('show.locked'), t('show.data')), quote(page.body));

export const projectLine = (x: ProjectOverview): string => blocks(lines(`## ${x.project.key} ${x.project.name} (${x.project.space})`, counts(x), left(x.left, x.left_task, elsewhere(x.project))));

export const projectDetail = (x: ProjectDetail): string =>
  blocks(lines(projectLine(x), ...facts(x)), lines(...x.pages.map((page) => `- ${x.project.key}/${page.title}`)), lines(...x.repos.map((repo) => `- ${repo.machine}: ${repo.path}`)));

export const launch = (view: LaunchView): string =>
  blocks(t('show.launch.counts', { open: view.open, total: view.open + view.done }), lines(...view.items.flatMap((item) => [taskLine(item), ...item.children.map(taskLine)])));

export function events(list: BoardEvent[]): string {
  const value = (x: unknown) => (x === null || x === undefined ? '∅' : typeof x === 'string' ? `«${x.slice(0, 120)}»` : JSON.stringify(x).slice(0, 120));
  return list
    .map((event) => {
      const changes = Object.entries(event.changes).map(([field, [before, after]]) => `${field}: ${value(before)} → ${value(after)}`);
      return `- ${event.seq}  ${event.actor.name}, ${age(event.at)}: ${event.entity_type} ${event.op}${changes.length ? ` (${changes.join('; ')})` : ''}${event.cause?.key ? `, ${t('show.cause', { key: event.cause.key })}` : ''}`;
    })
    .join('\n') || t('show.none');
}

export interface StatusView {
  health: { version: string };
  me: Awaited<ReturnType<ApiClient['me']>>;
  collectors: CollectorState[];
  backups: BackupState | null;
}

export function status({ health, me, collectors, backups }: StatusView, where: { url: string; profile: string; machine: string }): string {
  const role = me.owner ? 'owner' : me.kind === 'integration' ? 'integration' : 'agent';
  return lines(
    t('cli.status.server', { name: BRAND.name, version: health.version, url: where.url }),
    t('cli.status.me', { name: me.actor.name, role: t(`role.${role}`), profile: where.profile, machine: where.machine }),
    ...(collectors.length ? collectors.map((x) => t(x.late ? 'cli.status.collector.late' : 'cli.status.collector', { machine: x.machine, age: age(x.at), repos: x.repos })) : [t('cli.status.collector.none')]),
    backups && backupLine(backups),
    backups?.error && backups.last_try_at && t('cli.status.backup.error', { age: age(backups.last_try_at), error: backups.error }),
  );
}

export function home(info: HomeInfo): string {
  const to = info.moved_to;
  const other = info.peer?.name ?? to?.name ?? '';
  const state = {
    open: t('cli.home.open', { name: info.name }),
    closed: to?.url ? t('cli.home.closed.at', { name: to.name, url: to.url }) : t('cli.home.closed', { name: to?.name ?? other }),
    moving: t('cli.home.moving', { name: other }),
    arriving: t('cli.home.arriving', { cmd }),
    conflict: t('cli.home.conflict'),
  }[info.state];
  return lines(
    state,
    info.state !== 'closed' && (info.url ? t('cli.home.url', { url: info.url }) : t('cli.home.url.none', { cmd })),
    info.problem === 'unreachable' ? t('cli.move.quiet', { other }) : info.problem ? moveProblem(info.problem, other) : info.searching && t('cli.home.searching', { other }),
  );
}

export function moveProblem(problem: 'stale' | 'diverged' | 'no_link', other: string): string {
  return t(`cli.move.${problem}`, { other, cmd });
}

export function backup(state: BackupState): string {
  const place = state.places.find((x) => x.on);
  return lines(
    backupLine(state),
    state.running && t('cli.backup.running', { done: size(state.running.done), total: size(state.running.total) }),
    state.error && state.last_try_at && t('cli.status.backup.error', { age: age(state.last_try_at), error: state.error }),
    place && t('cli.backup.place.now', { address: place.address }),
    t('cli.backup.plan', { hour: state.hour, weeks: state.weeks, count: t(state.copies.length === 1 ? 'cli.backup.count1' : 'cli.backup.count', { n: state.copies.length }), size: size(state.size) }),
    state.passphrase && t(state.kept ? 'cli.backup.kept' : 'cli.backup.alone'),
  );
}

function backupLine(state: BackupState): string {
  if (state.passphrase && !state.on) return t('cli.status.backup.paused');
  if (!state.configured) return t('cli.status.backup.off');
  if (!state.passphrase) return t('cli.status.backup.passphrase');
  return state.last_ok_at ? t('cli.status.backup', { age: age(state.last_ok_at), size: size(state.bytes), max: size(state.max_bytes) }) : t('cli.status.backup.none');
}

/**
 * Only what is assigned to the owner: the sprint by the columns of its board, in their order, and the rest apart. What
 * Jira wrote goes behind a mark, like any text of the board.
 */
/** The order of the columns he saved, or how it goes without one. */
export const jiraOrder = (state: JiraState): string => (state.order?.length ? t('cli.jira.order', { list: state.order.join(' → ') }) : t('cli.jira.order.none', { cmd }));

export function jira(state: JiraState | null, now = Date.now()): string {
  if (!state) return t('error.jira_off');
  const items = state.items.filter((x) => x.mine !== false);
  const days = (x: JiraItem) => {
    const n = Math.max(0, Math.floor((now - Date.parse(x.since ?? x.updated_at)) / 86_400_000));
    return n ? tn('cli.jira.days', n) : t('cli.jira.days.zero');
  };
  const code = ({ code }: JiraItem) => {
    if (!code) return null;
    if (!code.pr) return code.branch ? t('cli.jira.branch') : null;
    const pr = code.pr.number ? t('cli.jira.pr', { n: code.pr.number }) : t('cli.jira.pr.unknown');
    return t(`cli.jira.pr.${code.pr.state}`, { pr });
  };
  const row = (x: JiraItem, ...more: (string | false | null | undefined)[]) =>
    `> - ${x.key} ${x.title} (${[x.type?.name, ...more, x.due_date && t('show.due', { date: x.due_date }), code(x), x.parent_key && t('cli.jira.part', { key: x.parent_key })].filter(Boolean).join(', ')})`;
  const sprint = ({ id, name, ends_at }: JiraState['sprints'][number]) => {
    const list = items.filter((x) => x.sprint === id);
    const names = state.column_names?.[id] ?? [];
    const groups = new Map<string, JiraItem[]>();
    // Columns of the board in their order, empty ones too, and then a state the board does not show.
    for (const column of names) groups.set(column, []);
    for (const x of list) {
      const at = x.column !== null && x.column !== undefined && names[x.column] !== undefined ? names[x.column]! : x.status;
      groups.set(at, [...(groups.get(at) ?? []), x]);
    }
    return lines(
      `## ${[name, ends_at && t('cli.jira.ends', { date: ends_at.slice(0, 10) })].filter(Boolean).join(', ')}`,
      blocks(...[...groups].filter(([, xs]) => xs.length).map(([column, xs]) => lines(`### ${column} (${xs.length})`, ...xs.map((x) => row(x, days(x)))))),
    );
  };
  const rest = items.filter((x) => !x.sprint);
  return blocks(
    lines(
      t('cli.jira.state', { site: state.site, age: age(state.read_at) }),
      t(state.writes ? 'cli.jira.writes.on' : 'cli.jira.writes.off', { cmd }),
      !!state.order?.length && jiraOrder(state),
      state.expires_on && t('cli.jira.expires', { date: state.expires_on }),
      state.error && t(state.error === 'key' ? 'cli.jira.key.bad' : 'cli.jira.down', { cmd }),
    ),
    ...state.sprints.map(sprint),
    rest.length > 0 && lines(`## ${t(state.sprints.length ? 'cli.jira.rest' : 'cli.jira.all')}`, ...rest.map((x) => row(x, x.status))),
    !items.length && t('show.none'),
  );
}
