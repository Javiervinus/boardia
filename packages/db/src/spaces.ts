import { BoardError, LIMITS, newId, requiredText, t, type Input, type Space } from '@task-board/core';
import { and, eq, isNull, ne } from 'drizzle-orm';
import { Ctx, diff, getSpace, openSpace, type ProjectRow, type SpaceRow } from './context.ts';
import { setArchived, toolOf } from './projects.ts';
import * as s from './schema.ts';
import { placeIn } from './tasks.ts';

export const listSpaces = (c: Ctx, archived = false): Space[] => c.spaces.filter((space) => Boolean(space.archived_at) === archived && c.canRead(space.id));

/** Two open folders never have the same name, because commands also find them by name. */
function freeName(c: Ctx, name: string, own?: string): string {
  const text = requiredText(t('field.name'), name, LIMITS.title);
  if (c.spaces.some((space) => space.id !== own && !space.archived_at && space.name.toLocaleLowerCase() === text.toLocaleLowerCase())) throw new BoardError('duplicate', { what: text });
  return text;
}

function slugFor(c: Ctx, name: string): string {
  const base = name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+/, '').slice(0, 26).replace(/-$/, '') || 'carpeta';
  for (let n = 1; ; n++) {
    const slug = n === 1 ? base : `${base}-${n}`;
    if (!c.spaces.some((space) => space.slug === slug)) return slug;
  }
}

export function createSpace(c: Ctx, input: Input<'createSpace'>): Space {
  c.requireOwner();
  if (c.spaces.some((space) => space.slug === input.slug || space.id === input.id)) throw new BoardError('duplicate', { what: input.slug ?? input.name });
  const id = input.id ?? newId();
  const name = freeName(c, input.name);
  c.db.insert(s.spaces).values({ id, slug: input.slug ?? slugFor(c, name), name, position: placeIn(c, s.spaces, s.spaces.position, undefined, 'last'), agents_can_read: input.agents_can_read ?? true, outside_work: input.outside_work ?? false }).run();
  c.forgetSpaces();
  c.emit({ entity: 'space', id, op: 'created', spaceId: id, changes: { name: [null, name] } });
  return getSpace(c, id);
}

function update(c: Ctx, space: SpaceRow, patch: Partial<SpaceRow>, op = 'updated'): Space {
  const changes = diff(space, patch);
  if (!Object.keys(changes).length) return space;
  c.db.update(s.spaces).set({ ...patch, version: space.version + 1 }).where(eq(s.spaces.id, space.id)).run();
  c.forgetSpaces();
  c.emit({ entity: 'space', id: space.id, op, spaceId: space.id, changes });
  return getSpace(c, space.id);
}

/** What comes from another tool is not for the agents, and neither is the folder that has it. */
function requireOwnWork(c: Ctx, space: SpaceRow): void {
  const project = c.db.select().from(s.projects).where(and(eq(s.projects.space_id, space.id), ne(s.projects.origin, 'local'))).get();
  if (project) throw new BoardError('external_space', { space: space.name, tool: toolOf(project) });
}

export function patchSpace(c: Ctx, ref: string, { before, after, ...input }: Input<'patchSpace'>): Space {
  c.requireOwner();
  const space = openSpace(c, ref);
  const patch: Partial<SpaceRow> = { ...input, ...(input.name !== undefined && { name: freeName(c, input.name, space.id) }) };
  if (input.agents_can_read && !space.agents_can_read) requireOwnWork(c, space);
  if (before || after) patch.position = placeIn(c, s.spaces, s.spaces.position, undefined, { before: before && getSpace(c, before).position, after: after && getSpace(c, after).position });
  return update(c, space, patch);
}

const projectsOf = (c: Ctx, space: SpaceRow, archivedAt: string | null): ProjectRow[] =>
  c.db.select().from(s.projects).where(and(eq(s.projects.space_id, space.id), archivedAt ? eq(s.projects.archived_at, archivedAt) : isNull(s.projects.archived_at))).all();

/** Its projects leave with it, at the same time. The ones that were archived before stay as they were. */
export function archiveSpace(c: Ctx, ref: string): Space {
  c.requireOwner();
  const space = openSpace(c, ref);
  requireOwnWork(c, space);
  if (listSpaces(c).length === 1) throw new BoardError('last_space', { name: space.name });
  for (const project of projectsOf(c, space, null)) setArchived(c, project, c.now);
  return update(c, space, { archived_at: c.now }, 'archived');
}

export const openAgain = (c: Ctx, space: SpaceRow): Space => (space.archived_at ? update(c, space, { archived_at: null }, 'restored') : space);

export function restoreSpace(c: Ctx, ref: string): Space {
  c.requireOwner();
  const space = getSpace(c, ref);
  if (!space.archived_at) return space;
  for (const project of projectsOf(c, space, space.archived_at)) setArchived(c, project, null);
  return openAgain(c, space);
}
