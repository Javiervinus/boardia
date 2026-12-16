import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getTableColumns, getTableName, isTable } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addSearchMiss, createProject, createTask, editDocument, getDocument, history, inspectCopy, listVersions, saveDocument, searchMisses, Store } from '../src/index.ts';
import * as schema from '../src/schema.ts';

const folder = mkdtempSync(join(tmpdir(), 'task-board-db-'));
const file = join(folder, 'board.db');
let store: Store;

beforeAll(() => {
  store = Store.create(file, 'Dueño');
});
afterAll(() => {
  store.close();
  rmSync(folder, { recursive: true });
});

describe('database', () => {
  it('has the same columns as the typed schema', () => {
    const sqlite = new DatabaseSync(file, { readOnly: true });
    const real = sqlite.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'search_index%' ORDER BY name").all() as { name: string }[];
    const typed = Object.values(schema).filter((table) => isTable(table));
    expect(typed.map(getTableName).sort()).toEqual(real.map((table) => table.name));
    for (const table of typed) {
      const columns = sqlite.prepare(`PRAGMA table_info(${getTableName(table)})`).all() as { name: string; type: string; notnull: number; pk: number }[];
      const shape = Object.values(getTableColumns(table)).map((x) => [x.name, x.getSQLType().toUpperCase(), x.notNull]);
      expect(shape, getTableName(table)).toEqual(columns.map((x) => [x.name, x.type, Boolean(x.notnull || x.pk)]));
    }
    sqlite.close();
  });

  it('saves nothing when an operation fails halfway', () => {
    const before = store.fingerprint();
    expect(() =>
      store.write(store.system, null, (c) => {
        createProject(c, { key: 'ERR', name: 'x', space: 'personal' });
        throw new Error('halfway');
      }),
    ).toThrow('halfway');
    expect(store.fingerprint()).toEqual(before);
  });

  it('refuses a database from a newer program', () => {
    const newer = join(folder, 'newer.db');
    const sqlite = new DatabaseSync(newer);
    sqlite.exec('PRAGMA user_version = 999');
    sqlite.close();
    expect(() => Store.open(newer)).toThrow(/versión más nueva/);
  });

  it('copies itself with the same fingerprint', () => {
    store.write(store.system, null, (c) => createTask(c, { project: createProject(c, { key: 'CPY', name: 'Copia', space: 'personal', page: '# Hola' }).key, title: 'Una' }));
    const copy = join(folder, 'copy.db');
    store.copyTo(copy);
    expect(inspectCopy(copy).fingerprint).toEqual(store.fingerprint());
  });

  it('keeps the searches that found nothing for two weeks, and never in a copy', () => {
    const old = new Date(Date.now() - 15 * 86_400_000).toISOString();
    store.write(store.system, null, (c) => {
      c.db.insert(schema.searchMisses).values({ text: 'de hace mucho', origin: 'app', at: old }).run();
      addSearchMiss(c, { text: '  vuelos   baratos ', from: 'bb' });
      // The same text from the same place, a moment later, is the same search.
      addSearchMiss(c, { text: 'vuelos baratos', from: 'bb' });
      addSearchMiss(c, { text: 'vuelos baratos', from: 'app' });
    });
    // Older than two weeks: gone with the next one noted.
    const misses = store.read(store.system, searchMisses);
    expect(misses.map((x) => [x.text, x.from])).toEqual([['vuelos baratos', 'app'], ['vuelos baratos', 'bb']]);
    expect(misses.every((x) => !Number.isNaN(Date.parse(x.at)))).toBe(true);
    store.write(store.system, null, (c) => void c.db.insert(schema.searchMisses).values({ text: 'otra vieja', origin: 'bb', at: old }).run());
    store.upkeep();
    expect(store.read(store.system, searchMisses)).toHaveLength(2);

    // They change nothing of the board, and stay on this computer.
    const copy = join(folder, 'copy-misses.db');
    store.copyTo(copy);
    expect(inspectCopy(copy).fingerprint).toEqual(store.fingerprint());
    const sqlite = new DatabaseSync(copy, { readOnly: true });
    expect(sqlite.prepare('SELECT count(*) AS n FROM search_misses').get()).toEqual({ n: 0 });
    sqlite.close();
  });

  it('joins the autosaves of one editing session in the history', () => {
    const id = store.write(store.system, null, (c) => createTask(c, { project: 'CPY', title: 'Sesión', description: 'uno' })).document_id;
    const run = <T>(fn: Parameters<typeof store.write<T>>[2]) => store.write(store.system, null, fn);
    for (const [base_version, body] of [[1, 'dos'], [2, 'tres'], [3, 'cuatro']] as const) run((c) => saveDocument(c, id, { base_version, body, session: 'a' }));
    run((c) => editDocument(c, id, { op: 'append', text: 'fin' }));
    expect(store.read(store.system, (c) => listVersions(c, id)).map((v) => v.number)).toEqual([5, 4, 1]);
    expect(store.read(store.system, (c) => getDocument(c, id)).body).toBe('cuatro\n\nfin');
    expect(store.read(store.system, (c) => listVersions(c, id, true)).map((v) => v.body)).toEqual(['cuatro\n\nfin', 'cuatro', 'uno']);
  });

  it('tells the history of a task with the one of its subtasks', () => {
    const run = <T>(fn: Parameters<typeof store.write<T>>[2]) => store.write(store.system, null, fn);
    const task = run((c) => createTask(c, { project: 'CPY', title: 'Madre' }));
    const kid = run((c) => createTask(c, { parent: task.id, title: 'Hija' }));
    const ids = (subtasks: boolean) => store.read(store.system, (c) => history(c, { task: task.id, subtasks })).map((e) => e.task_id);
    expect(ids(true)).toEqual([kid.id, task.id]);
    expect(ids(false)).toEqual([task.id]);
  });
});
