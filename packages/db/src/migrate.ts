import { existsSync, readdirSync, readFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { BoardError } from '@task-board/core';

// Beside the code in one file (the server of the desktop app), or one level up in the repository.
const beside = new URL('migrations/', import.meta.url);
const folder = existsSync(beside) ? beside : new URL('../migrations/', import.meta.url);
const migrations = readdirSync(folder)
  .filter((name) => /^\d{4}_.*\.sql$/.test(name))
  .sort()
  .map((name) => ({ version: Number(name.slice(0, 4)), file: new URL(name, folder) }));

export const SCHEMA_VERSION = migrations.at(-1)!.version;

export const schemaVersionOf = (sqlite: DatabaseSync): number => (sqlite.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;

/** Forward only. A database from a newer program is never touched. */
export function migrate(sqlite: DatabaseSync): void {
  const found = schemaVersionOf(sqlite);
  if (found > SCHEMA_VERSION) throw new BoardError('schema_newer', { found, supported: SCHEMA_VERSION });
  for (const { version, file } of migrations) {
    if (version <= found) continue;
    sqlite.exec('BEGIN IMMEDIATE');
    try {
      sqlite.exec(readFileSync(file, 'utf8'));
      sqlite.exec(`PRAGMA user_version = ${version}`);
      sqlite.exec('COMMIT');
    } catch (error) {
      sqlite.exec('ROLLBACK');
      throw error;
    }
  }
}
