import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { BoardError, DIALECT_VERSION, newId, positionBetween, t, type Fingerprint, type HistoryPoint, type StatusCategory } from '@task-board/core';
import { and, eq, lt } from 'drizzle-orm';
import { authenticate, ensureActor, tokenAlive } from './auth.ts';
import { Ctx, type Caller, type EventRow } from './context.ts';
import { pruneDrafts } from './documents.ts';
import { pruneSearchMisses } from './misses.ts';
import { drizzleOver, openSqlite, type Db } from './driver.ts';
import { migrate, SCHEMA_VERSION, schemaVersionOf } from './migrate.ts';
import * as s from './schema.ts';

export interface Mutation {
  key: string;
  /** Hash of method, path and body: the same key with another request is a mistake. */
  requestHash: string;
  /** False when the answer carries a secret. */
  keepResponse?: boolean;
  /** When it happened, if it is not now. */
  at?: string | undefined;
}

/** The only object that opens the database. The server runs operations through `read` and `write`. */
export class Store {
  readonly #sqlite: DatabaseSync;
  readonly #db: Db;
  readonly #listeners = new Set<(events: EventRow[]) => void>();
  readonly instanceId: string;

  private constructor(sqlite: DatabaseSync) {
    this.#sqlite = sqlite;
    this.#db = drizzleOver(sqlite);
    const id = this.#meta('instance_id');
    if (!id) throw new BoardError('not_initialized');
    this.instanceId = id;
  }

  static open(file: string): Store {
    const sqlite = openSqlite(file);
    try {
      migrate(sqlite);
      return new Store(sqlite);
    } catch (error) {
      sqlite.close();
      throw error;
    }
  }

  /** A new board: its identity, the owner, three spaces, the columns and a few labels. */
  static create(file: string, ownerName: string): Store {
    const sqlite = openSqlite(file);
    migrate(sqlite);
    const db = drizzleOver(sqlite);
    if (db.select().from(s.meta).where(eq(s.meta.key, 'instance_id')).get()) {
      sqlite.close();
      throw new BoardError('already_initialized');
    }
    inTransaction(sqlite, () => {
      const ownerId = ensureActor(db, 'person', ownerName);
      db.insert(s.meta).values([
        { key: 'instance_id', value: newId() },
        { key: 'owner_id', value: ownerId },
        { key: 'dialect', value: String(DIALECT_VERSION) },
      ]).run();
      let position: string | null = null;
      for (const [slug, name, open] of [['company', t('space.company'), false], ['freelance', t('space.freelance'), true], ['personal', t('space.personal'), true]] as const) {
        position = positionBetween(position, null);
        // Company data starts closed to agents, exports and the logo finder.
        db.insert(s.spaces).values({ id: newId(), slug, name, position, agents_can_read: open, export_enabled: open, push_details: open, find_icons: open }).run();
      }
      for (const category of ['todo', 'doing', 'done', 'canceled'] as const satisfies StatusCategory[]) {
        position = positionBetween(position, null);
        db.insert(s.statuses).values({ id: newId(), name: t(`status.${category}`), category, position }).run();
      }
      for (const [key, icon, color] of [['client', 'user', 'blue'], ['design', 'pen', 'violet'], ['bug', 'bug', 'red'], ['idea', 'bulb', 'ochre'], ['urgent', 'flag', 'red']] as const)
        db.insert(s.labels).values({ id: newId(), name: t(`label.${key}`), icon, color, created_at: new Date().toISOString() }).run();
    });
    return new Store(sqlite);
  }

  #meta(key: string): string | undefined {
    return this.#db.select().from(s.meta).where(eq(s.meta.key, key)).get()?.value;
  }

  /** The server itself acting for the owner: pairing and upkeep. */
  get system(): Caller {
    const owner = this.#db.select().from(s.actors).where(eq(s.actors.id, this.#meta('owner_id')!)).get()!;
    return { tokenId: '', actorId: owner.id, kind: owner.kind, name: owner.name, owner: true, cli: false };
  }

  authenticate = (secret: string): Caller | null => authenticate(this.#db, secret);
  tokenAlive = (tokenId: string): boolean => tokenAlive(this.#db, tokenId);

  read<T>(caller: Caller, operation: (c: Ctx) => T): T {
    this.#sqlite.exec('BEGIN');
    try {
      return operation(new Ctx(this.#db, caller));
    } finally {
      this.#sqlite.exec('ROLLBACK');
    }
  }

  /** Data, events and the idempotency record are saved together or not at all. */
  write<T>(caller: Caller, mutation: Mutation | null, operation: (c: Ctx) => T): T {
    // Only someone with a key can be told to wait or to go elsewhere; the server's own upkeep always runs.
    if (caller.tokenId) this.guard?.(caller);
    const c = new Ctx(this.#db, caller, mutation?.at);
    const result = inTransaction(this.#sqlite, () => {
      if (!mutation) return operation(c);
      const mine = and(eq(s.mutations.token_id, caller.tokenId), eq(s.mutations.key, mutation.key));
      const before = this.#db.select().from(s.mutations).where(mine).get();
      if (before) {
        if (before.request_hash !== mutation.requestHash || before.response === null) throw new BoardError('idempotency_reused');
        return before.response as T;
      }
      const value = operation(c);
      this.#db.insert(s.mutations).values({ token_id: caller.tokenId, key: mutation.key, request_hash: mutation.requestHash, response: mutation.keepResponse === false ? null : value, created_at: new Date().toISOString() }).run();
      return value;
    });
    if (c.events.length) for (const listener of this.#listeners) listener(c.events);
    return result;
  }

  /** Throws when this board does not take changes now, for example while it moves to another computer. */
  guard: ((caller: Caller) => void) | null = null;

  onEvents(listener: (events: EventRow[]) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  upkeep(): void {
    this.write(this.system, null, (c) => {
      c.db.delete(s.mutations).where(lt(s.mutations.created_at, new Date(Date.now() - 7 * 86_400_000).toISOString())).run();
      pruneDrafts(c);
      pruneSearchMisses(c);
    });
    this.#sqlite.exec('PRAGMA optimize');
  }

  /** A complete copy in one file, while people keep working. */
  copyTo(file: string): void {
    this.#sqlite.prepare('VACUUM INTO ?').run(file);
    // What was looked for stays on this computer: no copy carries it, not even in its free pages.
    // Nor the vectors: each computer makes its own, with the model it has.
    const copy = openSqlite(file);
    try {
      copy.exec('PRAGMA secure_delete = ON; DELETE FROM search_misses; DELETE FROM vectors;');
    } finally {
      copy.close();
    }
  }

  fingerprint = (): Fingerprint => fingerprint(this.#sqlite, this.instanceId);

  close(): void {
    this.#sqlite.close();
  }
}

function inTransaction<T>(sqlite: DatabaseSync, work: () => T): T {
  sqlite.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    sqlite.exec('COMMIT');
    return result;
  } catch (error) {
    if (sqlite.isTransaction) sqlite.exec('ROLLBACK');
    throw error;
  }
}

/** Left out because they change without anybody changing the board. Vectors are made again from the text on each computer. */
const SKIP_TABLES = new Set(['mutations', 'search_misses', 'vectors']);
const SKIP_COLUMNS = new Set(['last_used_at']);

function fingerprint(sqlite: DatabaseSync, instanceId: string): Fingerprint {
  const names = sqlite.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'search_index%' ORDER BY name").all() as { name: string }[];
  const tables: Fingerprint['tables'] = {};
  for (const { name } of names) {
    if (SKIP_TABLES.has(name)) continue;
    const columns = (sqlite.prepare(`PRAGMA table_info(${name})`).all() as { name: string }[]).map((x) => x.name).filter((x) => !SKIP_COLUMNS.has(x));
    const hash = createHash('sha256');
    let rows = 0;
    for (const row of sqlite.prepare(`SELECT ${columns.join(', ')} FROM ${name} ORDER BY ${columns.slice(0, 3).join(', ')}`).iterate()) {
      hash.update(`${JSON.stringify(Object.values(row))}\n`);
      rows++;
    }
    tables[name] = { rows, sha256: hash.digest('hex') };
  }
  const files = sqlite.prepare('SELECT DISTINCT sha256, size FROM attachments ORDER BY sha256').all() as { sha256: string; size: number }[];
  return {
    instance_id: instanceId,
    schema_version: schemaVersionOf(sqlite),
    tables,
    blobs: { count: files.length, bytes: files.reduce((sum, file) => sum + file.size, 0), sha256: createHash('sha256').update(files.map((file) => file.sha256).join('\n')).digest('hex') },
  };
}

/** Reads a copy without changing it: what it holds and whether it is whole. */
export function inspectCopy(file: string): { fingerprint: Fingerprint; blobs: { sha256: string; size: number }[]; tip: HistoryPoint } {
  const sqlite = openSqlite(file, true);
  try {
    const found = schemaVersionOf(sqlite);
    if (found > SCHEMA_VERSION) throw new BoardError('schema_newer', { found, supported: SCHEMA_VERSION });
    const check = sqlite.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
    if (check.integrity_check !== 'ok') throw new BoardError('backup_damaged', { what: check.integrity_check });
    const id = (sqlite.prepare("SELECT value FROM meta WHERE key = 'instance_id'").get() as { value: string }).value;
    // The last change of the board itself: keys of devices are each home's own, as in `tip`.
    const last = sqlite.prepare("SELECT seq, id FROM events WHERE entity_type != 'token' ORDER BY seq DESC LIMIT 1").get() as { seq: number; id: string } | undefined;
    return {
      fingerprint: fingerprint(sqlite, id),
      blobs: sqlite.prepare('SELECT DISTINCT sha256, size FROM attachments ORDER BY sha256').all() as { sha256: string; size: number }[],
      tip: last ? { seq: last.seq, event_id: last.id } : { seq: 0, event_id: null },
    };
  } finally {
    sqlite.close();
  }
}
