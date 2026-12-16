import {
  BoardError, firstSpace, hiddenCharacter, LIMITS, newId, ORIGINS, plainText, projectHealth, projectKeyFor, requiredText, t, USUAL_SPACE,
  type Input, type LeftState, type Origin, type Page, type Project, type ProjectIcon, type ProjectDetail, type ProjectOverview, type Repo, type Shelf, type TakenKey, type TaskRef,
} from '@task-board/core';
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, like, sql } from 'drizzle-orm';
import { getAttachment, linkAttachments, linkedTo, moveAttachments } from './attachments.ts';
import { Ctx, diff, getProject, getSpace, notFound, openSpace, writableProject, type ProjectRow } from './context.ts';
import { createDocument, getDocument, indexDocument } from './documents.ts';
import * as s from './schema.ts';
import { index } from './search.ts';
import { listSpaces, openAgain } from './spaces.ts';
import { placeIn, rekeyTasks, setTaskNote } from './tasks.ts';
import { isWork, launchView, leftOf, noteOf, refOf, taskDtos } from './tasks-read.ts';

const iconOf = (c: Ctx, row: ProjectRow): ProjectIcon => {
  if (row.icon_attachment_id) return { source: 'chosen', attachment_id: row.icon_attachment_id, emoji: null };
  if (row.icon_emoji) return { source: 'emoji', attachment_id: null, emoji: row.icon_emoji };
  if (row.icon_emoji === '') return { source: 'none', attachment_id: null, emoji: null };
  // With several, the best one shows until he picks.
  if (row.icon_auto_attachment_id) return { source: 'found', attachment_id: row.icon_auto_attachment_id, emoji: null };
  return { source: 'initials', attachment_id: null, emoji: null };
};

/** The codes and names it had before, oldest first. */
export const formerNames = (c: Ctx, id: string): string[] =>
  [
    ...new Set(
      c.db
        .all<{ name: string }>(
          sql`SELECT name FROM (
                SELECT json_extract(changes, '$.name[0]') AS name, seq FROM events WHERE project_id = ${id} AND entity_type = 'project' AND json_extract(changes, '$.name[0]') IS NOT NULL
                UNION ALL SELECT json_extract(changes, '$.key[0]'), seq FROM events WHERE project_id = ${id} AND entity_type = 'project' AND json_extract(changes, '$.key[0]') IS NOT NULL
              ) ORDER BY seq`,
        )
        .map((x) => x.name),
    ),
  ];

export function projectDto(c: Ctx, row: ProjectRow): Project {
  const home = c.db.select({ id: s.pages.id }).from(s.pages).where(and(eq(s.pages.project_id, row.id), eq(s.pages.is_home, true))).get();
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    space_id: row.space_id,
    space: c.spaces.find((space) => space.id === row.space_id)!.name,
    summary: row.summary,
    audience: row.audience,
    goal: row.goal,
    status: row.status,
    position: row.position,
    icon: iconOf(c, row),
    note: noteOf(c, row),
    home_page_id: home?.id ?? null,
    origin: row.origin,
    connection_id: row.connection_id,
    is_inbox: row.is_inbox,
    former: formerNames(c, row.id).filter((name) => name !== row.name && name !== row.key),
    version: row.version,
    created_at: row.created_at,
    updated_at: row.updated_at,
    archived_at: row.archived_at,
  };
}

function rows(c: Ctx, archived = false): ProjectRow[] {
  return c.db.select().from(s.projects)
    .where(and(archived ? isNotNull(s.projects.archived_at) : isNull(s.projects.archived_at), inArray(s.projects.space_id, c.readable))).orderBy(asc(s.projects.position)).all();
}
export const listProjects = (c: Ctx, archived = false): Project[] => rows(c, archived).map((row) => projectDto(c, row));

/** Newest first. A folder that was empty has nothing to bring back. */
export function listShelf(c: Ctx): Shelf {
  const gone = listProjects(c, true).sort((a, b) => b.archived_at!.localeCompare(a.archived_at!));
  const spaces = listSpaces(c, true);
  const withFolder = (p: Project) => spaces.find((x) => x.id === p.space_id && x.archived_at === p.archived_at);
  const tasks = (p: Project) => c.db.select({ n: count() }).from(s.tasks).where(and(eq(s.tasks.project_id, p.id), isNull(s.tasks.parent_id), isNull(s.tasks.archived_at))).get()!.n;
  return {
    folders: spaces.flatMap(({ id, name, archived_at }) => {
      const projects = gone.filter((p) => withFolder(p)?.id === id).length;
      return projects ? [{ id, name, projects, archived_at: archived_at! }] : [];
    }),
    projects: gone.filter((p) => !withFolder(p)).map((project) => ({ project, tasks: tasks(project) })),
  };
}

const indexProject = (c: Ctx, row: ProjectRow) => index(c, { type: 'project', id: row.id, projectId: row.id, title: `${row.name} ${row.key}`, body: [row.summary, row.audience, row.goal].join(' ') });

function update(c: Ctx, row: ProjectRow, patch: Partial<ProjectRow>, op = 'updated', changes = diff(row, patch)): ProjectRow {
  if (!Object.keys(diff(row, patch)).length) return row;
  const next = { ...row, ...patch, version: row.version + 1, updated_at: c.now };
  c.db.update(s.projects).set(next).where(eq(s.projects.id, row.id)).run();
  indexProject(c, next);
  c.emit({ entity: 'project', id: row.id, op, project: next, changes });
  return next;
}

function withNote(c: Ctx, row: ProjectRow, note: string | null | undefined): ProjectRow {
  if (note === undefined) return row;
  const text = note === null ? null : requiredText(t('field.note'), note, LIMITS.note);
  return update(c, row, { resume_note: text, resume_note_at: text && c.now, resume_note_author_id: text && c.caller.actorId }, 'noted', { note: [row.resume_note, text] });
}

export const setProjectNote = (c: Ctx, ref: string, note: string | null): Project => projectDto(c, withNote(c, writableProject(c, ref), note));

/** The note that travels with an edit belongs to the task, or to the project of the page. */
export function noteDocumentOwner(c: Ctx, documentId: string, note: string): void {
  const document = getDocument(c, documentId);
  if (document.owner_type === 'task') setTaskNote(c, document.owner_id, note);
  else setProjectNote(c, document.project_id, note);
}

const shortFields = (input: { summary?: string | undefined; audience?: string | undefined; goal?: string | undefined }) => ({
  ...(input.summary !== undefined && { summary: plainText(t('field.summary'), input.summary, LIMITS.shortText) }),
  ...(input.audience !== undefined && { audience: plainText(t('field.audience'), input.audience, LIMITS.shortText) }),
  ...(input.goal !== undefined && { goal: plainText(t('field.goal'), input.goal, LIMITS.shortText) }),
});

/** The same rule as `requireFreeKey`, as a list, so a form can propose a free code and say whose a taken one is. */
export function takenKeys(c: Ctx): TakenKey[] {
  const taken = new Map<string, TakenKey>();
  const add = (key: string, row?: { id: string; name: string; space_id: string }) => taken.set(key, { key, ...(row && c.canRead(row.space_id) ? { project_id: row.id, name: row.name } : { project_id: null, name: null }) });
  for (const { key } of c.db.all<{ key: string }>(sql`SELECT DISTINCT substr(key, 1, instr(key, '-') - 1) AS key FROM task_key_aliases`)) add(key);
  const all = c.db.select({ id: s.projects.id, name: s.projects.name, space_id: s.projects.space_id, key: s.projects.key }).from(s.projects).all();
  for (const alias of c.db.select().from(s.projectKeyAliases).all()) add(alias.key, all.find((row) => row.id === alias.project_id));
  for (const row of all) add(row.key, row);
  return [...taken.values()];
}

/** A code in use is taken, and so is one that still opens the project or the tasks that had it. */
function requireFreeKey(c: Ctx, key: string, own?: string): void {
  const alias = c.db.select().from(s.projectKeyAliases).where(eq(s.projectKeyAliases.key, key)).get();
  if (alias && alias.project_id === own) return;
  if (alias || c.db.select({ id: s.projects.id }).from(s.projects).where(eq(s.projects.key, key)).get() || c.db.select({ key: s.taskKeyAliases.key }).from(s.taskKeyAliases).where(like(s.taskKeyAliases.key, `${key}-%`)).get())
    throw new BoardError('duplicate', { what: key });
}

/** Where a project goes when nobody says it. The first one of a board always goes where the agents can see it. */
function defaultSpace(c: Ctx): string {
  const started = c.db.select({ id: s.projects.id }).from(s.projects).where(isNull(s.projects.archived_at)).get();
  return (!started && firstSpace(listSpaces(c))?.id) || USUAL_SPACE;
}

export function createProject(c: Ctx, input: Input<'createProject'>): Project {
  const space = openSpace(c, input.space ?? defaultSpace(c));
  const name = requiredText(t('field.name'), input.name, LIMITS.title);
  if (input.key) requireFreeKey(c, input.key);
  const taken = input.key ? null : new Set(takenKeys(c).map((one) => one.key));
  if ((input.origin ?? 'local') !== 'local' || input.is_inbox) c.requireOwner();
  const id = input.id ?? newId();
  c.db.insert(s.projects).values({
    id,
    space_id: space.id,
    key: input.key ?? projectKeyFor(name, (key) => taken!.has(key)),
    name,
    ...shortFields(input),
    status: input.status ?? 'active',
    origin: input.origin ?? 'local',
    is_inbox: input.is_inbox ?? false,
    position: placeIn(c, s.projects, s.projects.position, undefined, 'last'),
    created_by_id: c.caller.actorId,
    created_at: c.now,
    updated_at: c.now,
  }).run();
  const row = getProject(c, id);
  indexProject(c, row);
  c.emit({ entity: 'project', id, op: 'created', project: row, changes: { key: [null, row.key], name: [null, row.name] } });
  addPage(c, row, { title: t('page.home'), body: input.page ?? '' }, true);
  return projectDto(c, withNote(c, row, input.note));
}

export function patchProject(c: Ctx, ref: string, input: Input<'patchProject'>): Project {
  const row = writableProject(c, ref);
  const patch: Partial<ProjectRow> = { ...shortFields(input), ...(input.status && { status: input.status }), ...(input.name !== undefined && { name: requiredText(t('field.name'), input.name, LIMITS.title) }) };
  if (input.space) {
    const space = openSpace(c, input.space);
    if (space.id !== row.space_id) {
      c.requireOwner();
      if (row.origin !== 'local') throw new BoardError('external_stays', { name: row.name, tool: toolOf(row) });
      moveAttachments(c, linkTargets(c, row), space.id);
      patch.space_id = space.id;
      patch.position = placeIn(c, s.projects, s.projects.position, undefined, 'last');
    }
  }
  if (input.is_inbox !== undefined && input.is_inbox !== row.is_inbox) {
    c.requireOwner();
    patch.is_inbox = input.is_inbox;
  }
  if (input.origin && input.origin !== row.origin) {
    c.requireOwner();
    if (c.db.select({ id: s.tasks.id }).from(s.tasks).where(and(eq(s.tasks.project_id, row.id), isNull(s.tasks.archived_at))).get()) throw new BoardError('project_has_tasks', { name: row.name });
    patch.origin = input.origin;
  }
  if (input.key && input.key !== row.key) {
    c.requireOwner();
    requireFreeKey(c, input.key, row.id);
    patch.key = input.key;
    c.db.delete(s.projectKeyAliases).where(eq(s.projectKeyAliases.key, input.key)).run();
    // Without a single task nothing can name the old code, so it is free again.
    if (row.task_counter) c.db.insert(s.projectKeyAliases).values({ key: row.key, project_id: row.id, created_at: c.now }).run();
    rekeyTasks(c, { ...row, key: input.key });
  }
  if (input.before || input.after) {
    const at = (project: string | undefined) => project && getProject(c, project).position;
    patch.position = placeIn(c, s.projects, s.projects.position, undefined, { before: at(input.before), after: at(input.after) });
  }
  return projectDto(c, withNote(c, update(c, row, patch), input.note));
}

/** Everything in a project that can name a file. */
function linkTargets(c: Ctx, project: ProjectRow): { type: 'document' | 'comment' | 'icon' | 'icon_auto'; id: string }[] {
  const documents = c.db.select({ id: s.documents.id }).from(s.documents).where(eq(s.documents.project_id, project.id)).all();
  const comments = c.db.all<{ id: string }>(sql`
    SELECT id FROM comments WHERE target_id = ${project.id}
      OR target_id IN (SELECT id FROM tasks WHERE project_id = ${project.id})
      OR target_id IN (SELECT id FROM pages WHERE project_id = ${project.id})`);
  return [
    ...documents.map(({ id }) => ({ type: 'document' as const, id })),
    ...comments.map(({ id }) => ({ type: 'comment' as const, id })),
    { type: 'icon', id: project.id },
    { type: 'icon_auto', id: project.id },
  ];
}

export const toolOf = (project: ProjectRow): string => ORIGINS[project.origin as Origin] ?? project.origin;

export const setArchived = (c: Ctx, row: ProjectRow, at: string | null): ProjectRow => update(c, row, { archived_at: at }, at ? 'archived' : 'restored');

export function archiveProject(c: Ctx, ref: string): Project {
  c.requireOwner();
  return projectDto(c, setArchived(c, writableProject(c, ref), c.now));
}

/** It comes back to its folder and its place. An archived folder comes back with it, without the rest. */
export function restoreProject(c: Ctx, ref: string): Project {
  c.requireOwner();
  const row = getProject(c, ref);
  openAgain(c, getSpace(c, row.space_id));
  return projectDto(c, setArchived(c, row, null));
}

function logo(c: Ctx, id: string | null | undefined): string | null {
  if (!id) return null;
  const file = getAttachment(c, id);
  if (file.kind !== 'image') throw new BoardError('not_an_image');
  return file.id;
}

/** The icon the owner chose: an image, an emoji or the initials, kept as an empty emoji. Nothing goes back to the one that was found. */
export function setIcon(c: Ctx, ref: string, input: Input<'icon'>): Project {
  c.requireOwner();
  const row = writableProject(c, ref);
  const emoji = input.emoji?.trim() || null;
  if (emoji && (hiddenCharacter(emoji) || !/\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u.test(emoji) || [...new Intl.Segmenter().segment(emoji)].length !== 1)) throw new BoardError('emoji_invalid');
  const icon_attachment_id = emoji ? null : logo(c, input.attachment_id);
  linkAttachments(c, 'icon', row.id, icon_attachment_id ? [icon_attachment_id] : [], row, null);
  return projectDto(c, update(c, row, { icon_attachment_id, icon_emoji: input.initials && !icon_attachment_id ? (emoji ?? '') : emoji }));
}

/** The logos found in the folder. They never replace the chosen one. */
export function setAutoIcon(c: Ctx, ref: string, ids: string[]): Project {
  const row = writableProject(c, ref);
  if (ids.length && !getSpace(c, row.space_id).find_icons) throw new BoardError('forbidden');
  const found = ids.map((id) => logo(c, id)!);
  const linked = () => linkedTo(c, 'icon_auto', row.id).map((x) => x.id).join();
  const before = linked();
  linkAttachments(c, 'icon_auto', row.id, [...new Set(found)], row, null);
  const patch = { icon_auto_attachment_id: found[0] ?? null };
  // The first can stay the same while the others change, and how many there are decides what is shown.
  return projectDto(c, update(c, row, before === linked() ? patch : { ...patch, updated_at: c.now }, 'updated', diff(row, patch)));
}

export function listRepos(c: Ctx, filter: { machine?: string | undefined; projectId?: string } = {}): Repo[] {
  return c.db.select({ repo: s.projectRepos }).from(s.projectRepos).innerJoin(s.projects, eq(s.projects.id, s.projectRepos.project_id))
    .where(and(isNull(s.projectRepos.archived_at), isNull(s.projects.archived_at), inArray(s.projects.space_id, c.readable), filter.machine ? eq(s.projectRepos.machine, filter.machine) : undefined, filter.projectId ? eq(s.projects.id, filter.projectId) : undefined))
    .orderBy(asc(s.projectRepos.created_at)).all().map(({ repo: { archived_at: _, ...repo } }) => repo);
}

export function linkRepo(c: Ctx, ref: string, input: Input<'linkRepo'>): Repo {
  const project = writableProject(c, ref);
  const existing = c.db.select().from(s.projectRepos).where(and(eq(s.projectRepos.machine, input.machine), eq(s.projectRepos.path, input.path), isNull(s.projectRepos.archived_at))).get();
  if (existing && existing.project_id !== project.id) throw new BoardError('duplicate', { what: input.path });
  const row = existing ?? { id: newId(), project_id: project.id, machine: input.machine, path: input.path, remote: input.remote ?? null, created_at: c.now, archived_at: null };
  if (!existing) {
    c.db.insert(s.projectRepos).values(row).run();
    c.emit({ entity: 'repo', id: row.id, op: 'created', project, changes: { path: [null, row.path] } });
  }
  const { archived_at: _, ...repo } = row;
  return repo;
}

export function unlinkRepo(c: Ctx, id: string): Repo {
  const row = c.db.select().from(s.projectRepos).where(eq(s.projectRepos.id, id)).get();
  if (!row || row.archived_at) throw notFound(id);
  const project = getProject(c, row.project_id);
  c.db.update(s.projectRepos).set({ archived_at: c.now }).where(eq(s.projectRepos.id, id)).run();
  c.emit({ entity: 'repo', id, op: 'archived', project, changes: { path: [row.path, null] } });
  const { archived_at: _, ...repo } = row;
  return repo;
}

type PageRow = typeof s.pages.$inferSelect;
const pageDto = (c: Ctx, row: PageRow): Page => ({ ...row, locked: getDocument(c, row.document_id).locked });

export const listPages = (c: Ctx, projectId: string): Page[] =>
  c.db.select().from(s.pages).where(and(eq(s.pages.project_id, projectId), isNull(s.pages.archived_at))).orderBy(desc(s.pages.is_home), asc(s.pages.position)).all().map((row) => pageDto(c, row));

function addPage(c: Ctx, project: ProjectRow, input: { id?: string | undefined; title: string; body: string }, isHome: boolean): Page {
  const id = input.id ?? newId();
  const title = requiredText(t('field.title'), input.title, LIMITS.title);
  const document = createDocument(c, { project, ownerType: 'page', ownerId: id, title, body: input.body });
  const row: PageRow = { id, project_id: project.id, document_id: document.id, title, position: placeIn(c, s.pages, s.pages.position, eq(s.pages.project_id, project.id), 'last'), is_home: isHome, version: 1, created_at: c.now, updated_at: c.now, archived_at: null };
  c.db.insert(s.pages).values(row).run();
  c.emit({ entity: 'page', id, op: 'created', project, changes: { title: [null, title] } });
  return pageDto(c, row);
}

export function createPage(c: Ctx, ref: string, input: Input<'createPage'>): Page {
  const project = writableProject(c, ref);
  const page = addPage(c, project, { id: input.id, title: input.title, body: input.body ?? '' }, false);
  withNote(c, project, input.note);
  return page;
}

function getPage(c: Ctx, id: string): { row: PageRow; project: ProjectRow } {
  const row = c.db.select().from(s.pages).where(eq(s.pages.id, id)).get();
  if (!row) throw notFound(id);
  return { row, project: writableProject(c, row.project_id) };
}

function updatePage(c: Ctx, row: PageRow, project: ProjectRow, patch: Partial<PageRow>, op = 'updated'): PageRow {
  const changes = diff(row, patch);
  if (!Object.keys(changes).length) return row;
  const next = { ...row, ...patch, version: row.version + 1, updated_at: c.now };
  c.db.update(s.pages).set(next).where(eq(s.pages.id, row.id)).run();
  c.emit({ entity: 'page', id: row.id, op, project, changes });
  return next;
}

export function patchPage(c: Ctx, id: string, input: Input<'patchPage'>): Page {
  const { row, project } = getPage(c, id);
  const document = getDocument(c, row.document_id);
  if (input.locked !== undefined || input.is_home) c.requireOwner();
  if (document.locked && !c.caller.owner) throw new BoardError('page_locked');
  if (row.archived_at) throw new BoardError('archived', { key: row.title });
  if (input.locked !== undefined && input.locked !== document.locked) {
    c.db.update(s.documents).set({ locked: input.locked }).where(eq(s.documents.id, document.id)).run();
    c.emit({ entity: 'page', id, op: input.locked ? 'locked' : 'unlocked', project });
  }
  const patch: Partial<PageRow> = { ...(input.title !== undefined && { title: requiredText(t('field.title'), input.title, LIMITS.title) }) };
  if (input.is_home && !row.is_home) {
    c.db.update(s.pages).set({ is_home: false }).where(eq(s.pages.project_id, project.id)).run();
    patch.is_home = true;
  }
  if (input.before || input.after) {
    const at = (page: string | undefined) => page && getPage(c, page).row.position;
    patch.position = placeIn(c, s.pages, s.pages.position, eq(s.pages.project_id, project.id), { before: at(input.before), after: at(input.after) });
  }
  const next = updatePage(c, row, project, patch);
  if (patch.title) indexDocument(c, document, next.title);
  return pageDto(c, next);
}

export function archivePage(c: Ctx, id: string, archived: boolean): Page {
  c.requireOwner();
  const { row, project } = getPage(c, id);
  if (row.is_home) throw new BoardError('home_page');
  return pageDto(c, updatePage(c, row, project, { archived_at: archived ? c.now : null }, archived ? 'archived' : 'restored'));
}

/** One row of "how it goes". Health and counts are computed here and never stored. */
export function projectOverview(c: Ctx, row: ProjectRow, today = localDay()): ProjectOverview {
  const project = projectDto(c, row);
  const tasks = c.db.select().from(s.tasks).where(and(eq(s.tasks.project_id, row.id), isNull(s.tasks.archived_at))).orderBy(desc(s.tasks.updated_at)).all();
  const open = tasks.filter((task) => ['backlog', 'todo', 'doing'].includes(c.category(task.status_id)));
  const doing = open.filter((task) => c.category(task.status_id) === 'doing');
  const blocked = open.filter((task) => task.blocked_at).length;
  const overdue = open.filter((task) => task.due_date && task.due_date < today).length;

  const newest = tasks.filter((task) => task.resume_note_at).sort((a, b) => b.resume_note_at!.localeCompare(a.resume_note_at!))[0];
  const fromTask = newest && (!project.note || newest.resume_note_at! > project.note.at) ? newest : null;
  const left: LeftState = leftOf(c, { projectId: row.id }, fromTask ? noteOf(c, fromTask) : project.note);
  const left_task: TaskRef | null = fromTask ? refOf(c, fromTask) : null;

  const last_commit_at = c.db.select({ at: sql<string | null>`max(at)` }).from(s.activitySignals).where(eq(s.activitySignals.project_id, row.id)).get()?.at ?? null;
  const lastEvent = c.db.select({ at: sql<string | null>`max(at)` }).from(s.events).where(and(eq(s.events.project_id, row.id), isWork)).get()?.at;
  const last_activity_at = [last_commit_at, lastEvent].filter((at) => at != null).sort().at(-1) ?? null;
  // Without a repository, nothing is launched and no commit says how it goes: Vida, and any other list like it.
  const repo = !!c.db.select({ id: s.projectRepos.id }).from(s.projectRepos).where(and(eq(s.projectRepos.project_id, row.id), isNull(s.projectRepos.archived_at))).get();
  const launch = repo ? launchView(c, row.id) : { open: 0, done: 0 };
  return {
    project,
    left,
    left_task,
    health: projectHealth({ now: new Date(c.now), left, lastActivityAt: last_activity_at, blocked, overdue, repo }),
    half_done: taskDtos(c, doing),
    counts: { open: open.length, doing: doing.length, blocked, overdue },
    launch: { open: launch.open, total: launch.open + launch.done },
    last_activity_at,
    last_commit_at,
    pages: c.db.select({ id: s.pages.id, title: s.pages.title }).from(s.pages).where(and(eq(s.pages.project_id, row.id), eq(s.pages.is_home, false), isNull(s.pages.archived_at))).orderBy(asc(s.pages.position)).all(),
  };
}

/** Due dates are plain days, so they are compared with the day of the server's time zone. */
function localDay(): string {
  const now = new Date();
  return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
}

export const overview = (c: Ctx): ProjectOverview[] => rows(c).map((row) => projectOverview(c, row));

export function projectDetail(c: Ctx, ref: string): ProjectDetail {
  const row = getProject(c, ref);
  const icon_options = linkedTo(c, 'icon_auto', row.id).sort((a, b) => Number(b.id === row.icon_auto_attachment_id) - Number(a.id === row.icon_auto_attachment_id));
  return { ...projectOverview(c, row), pages: listPages(c, row.id), repos: listRepos(c, { projectId: row.id }), icon_options };
}
