import { BoardError, FRAME_VALIDATOR_VERSION, LIMITS, newId, plainText, t, type Attachment, type AttachmentKind, type Input, type StorageState } from '@task-board/core';
import { and, asc, eq, inArray, isNull, ne, notInArray, or, sql } from 'drizzle-orm';
import { Ctx, diff, getProject, getSpace, notFound, type TaskRow } from './context.ts';
import * as s from './schema.ts';
import { index } from './search.ts';

type Row = typeof s.attachments.$inferSelect;
type LinkTarget = (typeof s.attachmentLinks.$inferSelect)['target_type'];

export const attachmentDto = (c: Ctx, { author_id, validator_version: _, ...row }: Row): Attachment => ({ ...row, author: c.actor(author_id) });

export function getAttachment(c: Ctx, id: string): Row {
  const row = c.db.select().from(s.attachments).where(eq(s.attachments.id, id.toLowerCase())).get();
  if (!row || !c.canRead(row.space_id)) throw notFound(id);
  return row;
}

export interface NewAttachment {
  space: string;
  sha256: string;
  kind: AttachmentKind;
  mime: string;
  size: number;
  name: string;
  alt: string;
  width: number | null;
  height: number | null;
  hasScripts: boolean;
}

/** The file is already in the blob folder; this writes its card. */
export function createAttachment(c: Ctx, input: NewAttachment): Attachment {
  const space = getSpace(c, input.space);
  const alt = plainText(t('field.alt'), input.alt, LIMITS.alt);
  if (!alt && !c.caller.owner) throw new BoardError('alt_required');
  const row: Row = {
    id: newId(),
    space_id: space.id,
    sha256: input.sha256,
    kind: input.kind,
    mime: input.mime,
    size: input.size,
    name: plainText(t('field.name'), input.name, LIMITS.title) || input.sha256.slice(0, 8),
    alt,
    width: input.width,
    height: input.height,
    duration_ms: null,
    cover_attachment_id: null,
    validator_version: input.kind === 'html' ? FRAME_VALIDATOR_VERSION : null,
    has_scripts: input.hasScripts,
    author_id: c.caller.actorId,
    created_at: c.now,
  };
  c.db.insert(s.attachments).values(row).run();
  c.emit({ entity: 'attachment', id: row.id, op: 'created', spaceId: space.id, changes: { name: [null, row.name] } });
  return attachmentDto(c, row);
}

export function patchAttachment(c: Ctx, id: string, input: Input<'patchAttachment'>): Attachment {
  const row = getAttachment(c, id);
  if (!c.caller.owner && row.author_id !== c.caller.actorId) throw new BoardError('forbidden');
  if (input.cover_attachment_id) {
    const cover = getAttachment(c, input.cover_attachment_id);
    if (cover.kind !== 'image' || cover.space_id !== row.space_id) throw new BoardError('not_an_image');
  }
  const patch = { ...input, ...(input.alt !== undefined && { alt: plainText(t('field.alt'), input.alt, LIMITS.alt) }) };
  const changes = diff(row, patch);
  if (!Object.keys(changes).length) return attachmentDto(c, row);
  c.db.update(s.attachments).set(patch).where(eq(s.attachments.id, row.id)).run();
  c.emit({ entity: 'attachment', id: row.id, op: 'updated', spaceId: row.space_id, changes });
  return attachmentDto(c, getAttachment(c, id));
}

/** Keeps the list of who uses each file. The files must live in the space of the text that names them. */
export function linkAttachments(c: Ctx, target: LinkTarget, targetId: string, ids: string[], project: { id: string; space_id: string }, taskId: string | null): void {
  const rows = ids.length ? c.db.select().from(s.attachments).where(inArray(s.attachments.id, ids)).all() : [];
  for (const id of ids) {
    if (rows.find((row) => row.id === id)?.space_id !== project.space_id) throw new BoardError('attachment_unknown', { id });
  }
  c.db.delete(s.attachmentLinks).where(and(eq(s.attachmentLinks.target_type, target), eq(s.attachmentLinks.target_id, targetId))).run();
  for (const row of rows) {
    c.db.insert(s.attachmentLinks).values({ attachment_id: row.id, target_type: target, target_id: targetId }).run();
    if (target === 'document' || target === 'comment') index(c, { type: 'attachment', id: row.id, projectId: project.id, taskId, title: `${row.alt} ${row.name}`.trim() });
  }
}

export const linkedTo = (c: Ctx, target: LinkTarget, targetId: string): Attachment[] =>
  c.db.select({ file: s.attachments }).from(s.attachmentLinks).innerJoin(s.attachments, eq(s.attachments.id, s.attachmentLinks.attachment_id))
    .where(and(eq(s.attachmentLinks.target_type, target), eq(s.attachmentLinks.target_id, targetId))).orderBy(asc(s.attachments.id)).all().map(({ file }) => attachmentDto(c, file));

/** Files travel with the texts that name them. A file also used outside of the move stops it. */
export function moveAttachments(c: Ctx, targets: { type: LinkTarget; id: string }[], spaceId: string): void {
  if (!targets.length) return;
  const inside = or(...targets.map((x) => and(eq(s.attachmentLinks.target_type, x.type), eq(s.attachmentLinks.target_id, x.id))));
  const rows = c.db.selectDistinct({ file: s.attachments }).from(s.attachmentLinks).innerJoin(s.attachments, eq(s.attachments.id, s.attachmentLinks.attachment_id)).where(and(inside, ne(s.attachments.space_id, spaceId))).all();
  const keys = new Set(targets.map((x) => `${x.type}:${x.id}`));
  for (const { file } of rows) {
    const uses = c.db.select().from(s.attachmentLinks).where(eq(s.attachmentLinks.attachment_id, file.id)).all();
    if (uses.some((use) => !keys.has(`${use.target_type}:${use.target_id}`))) throw new BoardError('attachment_shared', { name: file.name });
    const ids = [file.id, ...(file.cover_attachment_id ? [file.cover_attachment_id] : [])];
    c.db.update(s.attachments).set({ space_id: spaceId }).where(inArray(s.attachments.id, ids)).run();
  }
}

export function listAttachmentsOf(c: Ctx, task: TaskRow): Attachment[] {
  const comments = c.db.select({ id: s.comments.id }).from(s.comments).where(and(eq(s.comments.target_type, 'task'), eq(s.comments.target_id, task.id), isNull(s.comments.archived_at)));
  return c.db
    .selectDistinct({ file: s.attachments })
    .from(s.attachmentLinks)
    .innerJoin(s.attachments, eq(s.attachments.id, s.attachmentLinks.attachment_id))
    .where(
      or(
        and(eq(s.attachmentLinks.target_type, 'document'), eq(s.attachmentLinks.target_id, task.document_id)),
        and(eq(s.attachmentLinks.target_type, 'comment'), inArray(s.attachmentLinks.target_id, comments)),
      ),
    )
    .orderBy(s.attachments.id)
    .all()
    .map(({ file }) => attachmentDto(c, file));
}

/** What each project keeps. A file used twice counts once, in the first project that has it. */
function usage(c: Ctx): Pick<StorageState, 'projects' | 'heavy'> {
  if (!c.caller.owner) return { projects: [], heavy: [] };
  const files = c.db.all<{ id: string; name: string; size: number; project_id: string | null }>(sql`
    SELECT a.id, a.name, a.size, min(coalesce(d.project_id, ct.project_id, cp.project_id, p.id)) AS project_id
    FROM attachments a
    LEFT JOIN attachment_links l ON l.attachment_id = a.id
    LEFT JOIN documents d ON l.target_type = 'document' AND d.id = l.target_id
    LEFT JOIN comments c ON l.target_type = 'comment' AND c.id = l.target_id
    LEFT JOIN tasks ct ON c.target_type = 'task' AND ct.id = c.target_id
    LEFT JOIN pages cp ON c.target_type = 'page' AND cp.id = c.target_id
    LEFT JOIN projects p ON p.id = CASE WHEN l.target_type IN ('icon', 'icon_auto') THEN l.target_id WHEN c.target_type = 'project' THEN c.target_id END
    GROUP BY a.sha256 ORDER BY a.size DESC, a.id`);
  const projects = new Map<string, number>();
  for (const { project_id, size } of files) if (project_id) projects.set(project_id, (projects.get(project_id) ?? 0) + size);
  return { projects: [...projects].map(([id, bytes]) => ({ id, bytes })).sort((a, b) => b.bytes - a.bytes), heavy: files.slice(0, 3) };
}

export function storage(c: Ctx): Pick<StorageState, 'count' | 'bytes' | 'unused' | 'projects' | 'heavy'> {
  c.requireOwner();
  const files = c.db.get<{ count: number; bytes: number }>(sql`SELECT count(*) AS count, coalesce(sum(size), 0) AS bytes FROM (SELECT DISTINCT sha256, size FROM attachments)`)!;
  const used = c.db.select({ id: s.attachmentLinks.attachment_id }).from(s.attachmentLinks);
  const unused = c.db.select({ n: sql<number>`count(*)` }).from(s.attachments).where(notInArray(s.attachments.id, used)).get()!.n;
  return { ...files, unused, ...usage(c) };
}

/** Where a comment or a page lives, to check the caller and to place its events. */
export function targetProject(c: Ctx, type: 'task' | 'project' | 'page', ref: string): { project: ReturnType<typeof getProject>; id: string; taskId: string | null; archivedKey: string | null } {
  if (type === 'project') {
    const project = getProject(c, ref);
    return { project, id: project.id, taskId: null, archivedKey: project.archived_at && project.key };
  }
  if (type === 'page') {
    const page = c.db.select().from(s.pages).where(eq(s.pages.id, ref)).get();
    if (!page) throw notFound(ref);
    const project = getProject(c, page.project_id);
    return { project, id: page.id, taskId: null, archivedKey: page.archived_at ? page.title : project.archived_at && project.key };
  }
  throw notFound(ref);
}
