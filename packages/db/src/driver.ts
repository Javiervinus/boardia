import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import { BetterSQLiteSession } from 'drizzle-orm/better-sqlite3/session';
import { BaseSQLiteDatabase, SQLiteSyncDialect } from 'drizzle-orm/sqlite-core';
import * as schema from './schema.ts';

/**
 * Drizzle 0.45 has no driver for the SQLite that ships with Node (1.0 does). Its better-sqlite3
 * session only needs `prepare`, so this gives it that shape without installing a native module.
 * Transactions are ours: see `Store.write`.
 */
export type Db = BaseSQLiteDatabase<'sync', unknown, typeof schema>;

interface Shim {
  run(...params: SQLInputValue[]): unknown;
  get(...params: SQLInputValue[]): unknown;
  all(...params: SQLInputValue[]): unknown[];
  raw(): Pick<Shim, 'get' | 'all'>;
}

function shim(statement: StatementSync): Shim {
  const methods = {
    run: (...params: SQLInputValue[]) => statement.run(...params),
    get: (...params: SQLInputValue[]) => statement.get(...params),
    all: (...params: SQLInputValue[]) => statement.all(...params),
  };
  return {
    ...methods,
    raw() {
      statement.setReturnArrays(true);
      return methods;
    },
  };
}

export function drizzleOver(sqlite: DatabaseSync): Db {
  const dialect = new SQLiteSyncDialect();
  const client = { prepare: (query: string) => shim(sqlite.prepare(query)) };
  const session = new BetterSQLiteSession(client as never, dialect, undefined);
  return new BaseSQLiteDatabase('sync', dialect, session as never, undefined) as unknown as Db;
}

export function openSqlite(file: string, readOnly = false): DatabaseSync {
  const sqlite = new DatabaseSync(file, { readOnly, timeout: 5000, enableForeignKeyConstraints: true });
  if (!readOnly) sqlite.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
  return sqlite;
}
