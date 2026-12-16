import { BoardError, newId, type ActorKind, type ActorRef, type BoardEvent, type Status, type StatusCategory } from '@task-board/core';
import { asc, eq, max } from 'drizzle-orm';
import type { Db } from './driver.ts';
import * as s from './schema.ts';

export type SpaceRow = typeof s.spaces.$inferSelect;
export type ProjectRow = typeof s.projects.$inferSelect;
export type TaskRow = typeof s.tasks.$inferSelect;
export type DocumentRow = typeof s.documents.$inferSelect;
export type EventRow = typeof s.events.$inferSelect;

/** Who asks. Only a device of the owner has `owner`; agents and integrations share the stricter rules. */
export interface Caller {
  tokenId: string;
  actorId: string;
  kind: ActorKind;
  name: string;
  owner: boolean;
  /** A key of the `tb` program. It reads like the owner, and never writes to Jira. */
  cli: boolean;
}

export interface EventInput {
  entity: string;
  id: string;
  op: string;
  project?: { id: string; space_id: string } | undefined;
  spaceId?: string | undefined;
  taskId?: string | undefined;
  changes?: Record<string, [unknown, unknown]> | undefined;
  cause?: BoardEvent['cause'] | undefined;
}

/** One operation: the open transaction, who asks, and small lists that are read at most once. */
export class Ctx {
  readonly db: Db;
  readonly caller: Caller;
  readonly now: string;
  readonly events: EventRow[] = [];
  #actors: Map<string, ActorRef> | undefined;
  #spaces: SpaceRow[] | undefined;
  #statuses: Status[] | undefined;

  /** Only the owner brings something from before, with the day it happened. */
  constructor(db: Db, caller: Caller, at?: string) {
    this.db = db;
    this.caller = caller;
    const now = new Date().toISOString();
    if (at) this.requireOwner();
    if (at && at > now) throw new BoardError('invalid', { path: 'at', message: at });
    this.now = at ?? now;
  }

  actor(id: string): ActorRef {
    let found = this.#actors?.get(id);
    if (!found) {
      this.#actors = new Map(this.db.select().from(s.actors).all().map(({ id, kind, name }) => [id, { id, kind, name }]));
      found = this.#actors.get(id);
    }
    if (!found) throw notFound(id);
    return found;
  }

  get spaces(): SpaceRow[] {
    return (this.#spaces ??= this.db.select().from(s.spaces).orderBy(asc(s.spaces.position)).all());
  }
  forgetSpaces(): void {
    this.#spaces = undefined;
  }

  /** Spaces this caller can read. Everything else does not exist for it. */
  get readable(): string[] {
    return this.spaces.filter((space) => this.canRead(space.id)).map((space) => space.id);
  }
  canRead(spaceId: string): boolean {
    return this.caller.owner || Boolean(this.spaces.find((space) => space.id === spaceId)?.agents_can_read);
  }

  get statuses(): Status[] {
    return (this.#statuses ??= this.db.select().from(s.statuses).orderBy(asc(s.statuses.position)).all());
  }
  category(statusId: string): StatusCategory {
    return this.statuses.find((status) => status.id === statusId)!.category;
  }
  /**
   * A status by its category (todo, doing, done, canceled) or its id, never by the name of its column:
   * names can change and differ by project, the categories stay.
   */
  status(ref: string): Status {
    const category = ref.trim().toLowerCase();
    const found = this.statuses.find((x) => x.id === ref || x.category === category);
    if (!found) {
      const categories = [...new Set(this.statuses.map((x) => x.category))];
      throw new BoardError('status_unknown', { status: ref, categories: categories.join(', ') }, { categories });
    }
    return found;
  }

  requireOwner(): void {
    if (!this.caller.owner) throw new BoardError('owner_only');
  }

  emit(input: EventInput): void {
    const last = this.db.select({ seq: max(s.events.seq) }).from(s.events).get()?.seq ?? 0;
    const row: EventRow = {
      id: newId(),
      seq: last + 1,
      at: this.now,
      actor_id: this.caller.actorId,
      space_id: input.project?.space_id ?? input.spaceId ?? null,
      project_id: input.project?.id ?? null,
      task_id: input.taskId ?? null,
      entity_type: input.entity,
      entity_id: input.id,
      op: input.op,
      changes: input.changes ?? {},
      cause: input.cause ?? null,
    };
    this.db.insert(s.events).values(row).run();
    this.events.push(row);
  }
}

/** Only the fields that really change, as `[before, after]`. Empty when nothing changes. */
export function diff<T extends object>(row: T, patch: Partial<T>): Record<string, [unknown, unknown]> {
  const changes: Record<string, [unknown, unknown]> = {};
  for (const [field, value] of Object.entries(patch)) {
    const before = row[field as keyof T];
    if (value !== undefined && value !== before) changes[field] = [before, value];
  }
  return changes;
}

export const notFound = (what: string): BoardError => new BoardError('not_found', { what });

/** Accepts the id, the code or any code the project had before. */
export function getProject(c: Ctx, ref: string): ProjectRow {
  const key = ref.toUpperCase();
  const row =
    c.db.select().from(s.projects).where(eq(s.projects.id, ref)).get() ??
    c.db.select().from(s.projects).where(eq(s.projects.key, key)).get() ??
    c.db.select({ project: s.projects }).from(s.projectKeyAliases).innerJoin(s.projects, eq(s.projects.id, s.projectKeyAliases.project_id)).where(eq(s.projectKeyAliases.key, key)).get()?.project;
  if (!row || !c.canRead(row.space_id)) throw notFound(ref);
  return row;
}

export function writableProject(c: Ctx, ref: string): ProjectRow {
  const project = getProject(c, ref);
  if (project.archived_at) throw new BoardError('archived', { key: project.key });
  return project;
}

export function getSpace(c: Ctx, ref: string): SpaceRow {
  const named = c.spaces.filter((x) => x.id === ref || x.slug === ref.toLowerCase() || x.name.toLocaleLowerCase() === ref.toLocaleLowerCase());
  const space = named.find((x) => !x.archived_at) ?? named[0];
  if (!space || !c.canRead(space.id)) throw notFound(ref);
  return space;
}

export function openSpace(c: Ctx, ref: string): SpaceRow {
  const space = getSpace(c, ref);
  if (space.archived_at) throw new BoardError('archived', { key: space.name });
  return space;
}
