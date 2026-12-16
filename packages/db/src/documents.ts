import {
  applyOp, BoardError, canonicalMarkdown, DIALECT_VERSION, markdownText, merge, newId,
  type BoardDocument, type CanonicalMarkdown, type DocumentOp, type DocumentVersion, type Input,
} from '@task-board/core';
import { and, desc, eq, lt, sql } from 'drizzle-orm';
import { linkAttachments } from './attachments.ts';
import { Ctx, getProject, notFound, type DocumentRow, type ProjectRow } from './context.ts';
import * as s from './schema.ts';
import { index } from './search.ts';

const SESSION_MINUTES = 60;
const VERSIONS_WITH_TEXT = 100;

export interface DocumentConflict {
  base_body: string | null;
  current_body: string;
  current_version: number;
  draft_id: string;
}

export function getDocument(c: Ctx, id: string): DocumentRow {
  const row = c.db.select().from(s.documents).where(eq(s.documents.id, id)).get();
  if (!row) throw notFound(id);
  getProject(c, row.project_id);
  return row;
}

export const documentDto = (c: Ctx, row: DocumentRow, merged = false): BoardDocument => ({
  id: row.id,
  body: row.body,
  version: row.version,
  dialect: row.dialect,
  locked: row.locked,
  updated_by: c.actor(row.updated_by_id),
  updated_at: row.updated_at,
  ...(merged && { merged }),
});

interface Owner {
  project: ProjectRow;
  taskId: string | null;
  title: string;
}

function ownerOf(c: Ctx, row: DocumentRow): Owner {
  const project = getProject(c, row.project_id);
  if (row.owner_type === 'task') {
    const task = c.db.select().from(s.tasks).where(eq(s.tasks.id, row.owner_id)).get()!;
    if (task.origin !== 'local') throw new BoardError('external_readonly', { key: task.key });
    if (task.archived_at) throw new BoardError('archived', { key: task.key });
    if (project.archived_at) throw new BoardError('archived', { key: project.key });
    return { project, taskId: task.id, title: task.title };
  }
  const page = c.db.select().from(s.pages).where(eq(s.pages.id, row.owner_id)).get()!;
  if (page.archived_at || project.archived_at) throw new BoardError('archived', { key: page.archived_at ? page.title : project.key });
  return { project, taskId: null, title: page.title };
}

export const indexDocument = (c: Ctx, row: Pick<DocumentRow, 'owner_type' | 'owner_id' | 'project_id' | 'body'>, title: string): void =>
  index(c, { type: row.owner_type, id: row.owner_id, projectId: row.project_id, taskId: row.owner_type === 'task' ? row.owner_id : null, title, body: markdownText(row.body) });

/** Called with the page or the task that owns the text. */
export function createDocument(c: Ctx, input: { project: ProjectRow; ownerType: 'page' | 'task'; ownerId: string; title: string; body: string }): DocumentRow {
  const text = canonicalMarkdown(input.body);
  const row: DocumentRow = {
    id: newId(),
    project_id: input.project.id,
    owner_type: input.ownerType,
    owner_id: input.ownerId,
    body: text.body,
    version: 1,
    dialect: DIALECT_VERSION,
    locked: false,
    updated_by_id: c.caller.actorId,
    updated_at: c.now,
  };
  c.db.insert(s.documents).values(row).run();
  keepVersion(c, row, null);
  linkAttachments(c, 'document', row.id, text.attachments, input.project, input.ownerType === 'task' ? input.ownerId : null);
  indexDocument(c, row, input.title);
  return row;
}

function keepVersion(c: Ctx, row: DocumentRow, session: string | null): void {
  c.db.insert(s.documentVersions)
    .values({ id: newId(), document_id: row.id, number: row.version, state: 'saved', body: row.body, base_version: null, session_id: session, author_id: row.updated_by_id, created_at: row.updated_at }).run();
}

function commit(c: Ctx, row: DocumentRow, owner: Owner, text: CanonicalMarkdown, session: string | null): DocumentRow {
  if (text.body === row.body) return row;
  const next: DocumentRow = { ...row, body: text.body, version: row.version + 1, dialect: DIALECT_VERSION, updated_by_id: c.caller.actorId, updated_at: c.now };
  c.db.update(s.documents).set(next).where(eq(s.documents.id, row.id)).run();
  keepVersion(c, next, session);
  linkAttachments(c, 'document', row.id, text.attachments, owner.project, owner.taskId);
  indexDocument(c, next, owner.title);
  c.db.update(row.owner_type === 'task' ? s.tasks : s.pages).set({ updated_at: c.now }).where(eq(row.owner_type === 'task' ? s.tasks.id : s.pages.id, row.owner_id)).run();
  pruneSession(c, row.id);
  c.emit({ entity: 'document', id: row.id, op: 'updated', project: owner.project, taskId: owner.taskId ?? undefined, changes: { version: [row.version, next.version] }, cause: { type: row.owner_type, id: row.owner_id } });
  return next;
}

/** Autosaves of one editing session end up as a single version. Recent ones stay: they can be the base of a merge. */
function pruneSession(c: Ctx, documentId: string): void {
  const limit = new Date(Date.parse(c.now) - SESSION_MINUTES * 60_000).toISOString();
  c.db.run(sql`
    DELETE FROM document_versions AS v
    WHERE v.document_id = ${documentId} AND v.state = 'saved' AND v.session_id IS NOT NULL AND v.created_at < ${limit}
      AND EXISTS (SELECT 1 FROM document_versions n WHERE n.document_id = v.document_id AND n.session_id = v.session_id AND n.author_id = v.author_id AND n.number = v.number + 1)`);
}

function guard(c: Ctx, row: DocumentRow): void {
  if (row.locked && !c.caller.owner) throw new BoardError('page_locked');
}

/** Partial edit: applied on the latest text, so two agents in different sections never collide. */
export function editDocument(c: Ctx, id: string, op: DocumentOp): BoardDocument {
  const row = getDocument(c, id);
  const owner = ownerOf(c, row);
  guard(c, row);
  return documentDto(c, commit(c, row, owner, canonicalMarkdown(applyOp(row.body, op)), null));
}

/**
 * Whole text from an editor. A change of other people in another part is merged. In the same
 * part nothing is overwritten: the draft is kept and the caller gets both texts.
 */
export function saveDocument(c: Ctx, id: string, input: Input<'saveDocument'>): BoardDocument | { conflict: DocumentConflict } {
  if (!c.caller.owner) throw new BoardError('agents_edit_by_parts');
  const row = getDocument(c, id);
  const owner = ownerOf(c, row);
  if (input.base_version > row.version) throw new BoardError('version_unknown', { version: input.base_version });
  const mine = canonicalMarkdown(input.body);
  const session = input.session ?? null;
  if (input.base_version === row.version) return documentDto(c, commit(c, row, owner, mine, session));

  const base = c.db.select().from(s.documentVersions).where(and(eq(s.documentVersions.document_id, id), eq(s.documentVersions.number, input.base_version))).get();
  const merged = base ? tryMerge(base.body, mine.body, row.body) : null;
  if (merged) return documentDto(c, commit(c, row, owner, merged, session), true);

  if (session) {
    c.db.delete(s.documentVersions).where(and(eq(s.documentVersions.document_id, id), eq(s.documentVersions.state, 'conflict'), eq(s.documentVersions.session_id, session))).run();
  }
  const draftId = newId();
  c.db.insert(s.documentVersions)
    .values({ id: draftId, document_id: id, number: null, state: 'conflict', body: mine.body, base_version: input.base_version, session_id: session, author_id: c.caller.actorId, created_at: c.now }).run();
  c.emit({ entity: 'document', id, op: 'conflict', project: owner.project, taskId: owner.taskId ?? undefined, cause: { type: row.owner_type, id: row.owner_id } });
  return { conflict: { base_body: base?.body ?? null, current_body: row.body, current_version: row.version, draft_id: draftId } };
}

function tryMerge(base: string, mine: string, theirs: string): CanonicalMarkdown | null {
  const result = merge(base, mine, theirs);
  if (!result.ok) return null;
  try {
    return canonicalMarkdown(result.body);
  } catch {
    return null;
  }
}

/** Newest first, with one entry per editing session. With their texts, only the last ones. */
export function listVersions(c: Ctx, id: string, bodies = false): DocumentVersion[] {
  getDocument(c, id);
  const rows = c.db.select().from(s.documentVersions).where(eq(s.documentVersions.document_id, id)).orderBy(desc(s.documentVersions.created_at), desc(s.documentVersions.id)).all();
  let newer: (typeof rows)[number] | undefined;
  const kept = rows.filter((row) => {
    if (row.state === 'conflict') return !bodies;
    const sameSession = newer?.session_id && newer.session_id === row.session_id && newer.author_id === row.author_id;
    newer = row;
    return !sameSession;
  });
  return bodies ? kept.slice(0, VERSIONS_WITH_TEXT).map((row) => ({ ...versionDto(c, row), body: row.body })) : kept.map((row) => versionDto(c, row));
}

const versionDto = (c: Ctx, row: typeof s.documentVersions.$inferSelect): DocumentVersion => ({ id: row.id, number: row.number, state: row.state, author: c.actor(row.author_id), created_at: row.created_at });

export function getVersion(c: Ctx, id: string, versionId: string): DocumentVersion & { body: string } {
  getDocument(c, id);
  const row = c.db.select().from(s.documentVersions).where(and(eq(s.documentVersions.document_id, id), eq(s.documentVersions.id, versionId))).get();
  if (!row) throw notFound(versionId);
  return { ...versionDto(c, row), body: row.body };
}

export function restoreVersion(c: Ctx, id: string, versionId: string): BoardDocument {
  c.requireOwner();
  const row = getDocument(c, id);
  return documentDto(c, commit(c, row, ownerOf(c, row), canonicalMarkdown(getVersion(c, id, versionId).body), null));
}

/** Drafts of a conflict that nobody recovered in 90 days. */
export function pruneDrafts(c: Ctx): void {
  const limit = new Date(Date.parse(c.now) - 90 * 86_400_000).toISOString();
  c.db.delete(s.documentVersions).where(and(eq(s.documentVersions.state, 'conflict'), lt(s.documentVersions.created_at, limit))).run();
}
