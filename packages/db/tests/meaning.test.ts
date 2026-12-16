import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createPage, createProject, createTask, dropStaleVectors, inspectCopy, moveToProject, nearest, passagesToMake, patchTask, saveVectors, search, similarTasks, Store, type Caller, type Ctx,
} from '../src/index.ts';

/** A model of five ideas, enough to tell what means the same: each word of an idea counts once. */
const IDEAS = [
  ['pasaje', 'vuelos', 'avion', 'aeropuerto', 'escala'],
  ['carro', 'auto', 'mecanico', 'llantas'],
  ['factura', 'contador', 'impuestos'],
];
export function meaningOf(text: string): Float32Array {
  const words = text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').split(/\W+/);
  const vector = new Float32Array(IDEAS.length + 1);
  IDEAS.forEach((idea, i) => (vector[i] = words.filter((word) => idea.includes(word)).length));
  vector[IDEAS.length] = 0.3;
  const norm = Math.hypot(...vector);
  return vector.map((x) => x / norm);
}

const MODEL = 'ideas@1';
const folder = mkdtempSync(join(tmpdir(), 'task-board-meaning-'));
let store: Store;
let agent: Caller;
const as = <T>(caller: Caller, work: (c: Ctx) => T) => store.read(caller, work);
const indexAll = (model = MODEL) => {
  const { passages } = store.read(store.system, (c) => passagesToMake(c, model));
  store.write(store.system, null, (c) => saveVectors(c, model, passages.map((passage) => ({ passage, vector: meaningOf(passage.text) }))));
  return passages.length;
};
const meaning = (text: string, min = 0.8) => ({ vector: meaningOf(text), model: MODEL, min });

beforeAll(() => {
  store = Store.create(join(folder, 'board.db'), 'Dueño');
  agent = { ...store.system, kind: 'agent', name: 'Robot', owner: false };
  store.write(store.system, null, (c) => {
    // Company work: closed to agents. Its task is the one that means most like «pasaje».
    createProject(c, { key: 'EMP', name: 'Oficina', space: 'company' });
    createTask(c, { project: 'EMP', title: 'Pasaje', description: 'Viaje a Lima del directorio' });
    createProject(c, { key: 'VIAJE', name: 'Vacaciones', space: 'personal' });
    createTask(c, { project: 'VIAJE', title: 'Comparar vuelos con escala', description: 'Avión al aeropuerto de Quito' });
    createTask(c, { project: 'VIAJE', title: 'Revisar el carro', description: 'Llevarlo al mecánico' });
    createTask(c, { project: 'VIAJE', title: 'Reservar el hotel' });
    createPage(c, 'VIAJE', { title: 'Lista de aeropuerto y vuelos' });
  });
  indexAll();
});
afterAll(() => {
  store.close();
  rmSync(folder, { recursive: true });
});

describe('vectors', () => {
  it('are made once for each text, and again when the text or the model changes', () => {
    const before = store.read(store.system, (c) => passagesToMake(c, MODEL));
    expect(before.passages).toEqual([]);
    expect(before.done).toBe(before.total);
    store.write(store.system, null, (c) => patchTask(c, 'VIAJE-3', { title: 'Reservar el hotel cerca del aeropuerto' }));
    expect(store.read(store.system, (c) => passagesToMake(c, MODEL)).passages.map((p) => p.text)).toEqual(['Reservar el hotel cerca del aeropuerto']);
    expect(indexAll()).toBe(1);
    // Another model makes them all again, and the old ones go away.
    const total = before.total;
    expect(store.read(store.system, (c) => passagesToMake(c, 'otro@2')).passages).toHaveLength(total);
    expect(store.write(store.system, null, (c) => dropStaleVectors(c, MODEL))).toBe(0);
    expect(store.write(store.system, null, (c) => dropStaleVectors(c, 'otro@2'))).toBe(total);
    expect(indexAll()).toBe(total);
  });

  it('leave out the spaces the caller cannot read before comparing anything', () => {
    const query = meaningOf('pasaje');
    // The owner sees the company task first; the agent, with room for only one, still gets one of its own.
    expect(as(store.system, (c) => nearest(c, query, MODEL, { limit: 1 })).map((x) => x.title)).toEqual(['Pasaje']);
    const mine = as(agent, (c) => nearest(c, query, MODEL, { limit: 1 }));
    expect(mine).toHaveLength(1);
    expect(mine[0]!.title).not.toBe('Pasaje');
    expect(as(agent, (c) => nearest(c, query, MODEL, { limit: 50 })).map((x) => x.title)).not.toContain('Pasaje');
  });

  it('find what means the same without the words, and nothing of a closed space', () => {
    const owner = as(store.system, (c) => search(c, 'pasaje', { meaning: meaning('pasaje') }));
    expect(owner.map((hit) => hit.title)).toContain('Pasaje');
    const hits = as(agent, (c) => search(c, 'pasaje', { meaning: meaning('pasaje') }));
    expect(hits.map((hit) => hit.title).sort()).toEqual(['Comparar vuelos con escala', 'Lista de aeropuerto y vuelos', 'Reservar el hotel cerca del aeropuerto']);
    expect(hits.every((hit) => hit.meaning)).toBe(true);
    expect(hits.find((hit) => hit.type === 'page')).toMatchObject({ project_key: 'VIAJE' });
    // Without the meaning, the words alone find nothing.
    expect(as(agent, (c) => search(c, 'pasaje'))).toEqual([]);
  });

  it('join the words: what has them comes first, marked as before', () => {
    const hits = as(agent, (c) => search(c, 'aeropuerto', { meaning: meaning('aeropuerto') }));
    expect(hits[0]).not.toHaveProperty('meaning');
    expect(hits.map((hit) => hit.title)).toContain('Comparar vuelos con escala');
    // Every word was found: what only the meaning adds has to clear the stricter floor.
    const loose = as(agent, (c) => search(c, 'vuelos', { meaning: meaning('vuelos') }));
    expect(loose.filter((hit) => hit.meaning).map((hit) => hit.title)).toEqual(['Reservar el hotel cerca del aeropuerto']);
    const sure = as(agent, (c) => search(c, 'vuelos', { meaning: { ...meaning('vuelos'), sure: 2 } }));
    expect(sure.some((hit) => hit.meaning)).toBe(false);
    expect(sure.map((hit) => hit.title)).toContain('Comparar vuelos con escala');
    // Filters still apply to what the meaning finds: only open tasks of the project.
    const filtered = as(agent, (c) => search(c, 'pasaje pendientes', { meaning: meaning('pasaje') }));
    expect(filtered.map((hit) => hit.type)).toEqual(['task', 'task']);
  });

  it('follow a task into a closed space at once, without being made again', () => {
    store.write(store.system, null, (c) => {
      createTask(c, { project: 'VIAJE', title: 'Factura del contador' });
      createProject(c, { key: 'CAJA', name: 'Caja', space: 'company' });
    });
    indexAll();
    const query = meaningOf('impuestos');
    expect(as(agent, (c) => nearest(c, query, MODEL, { min: 0.8 })).map((x) => x.title)).toEqual(['Factura del contador']);
    store.write(store.system, null, (c) => moveToProject(c, 'VIAJE-4', { project: 'CAJA' }));
    expect(store.read(store.system, (c) => passagesToMake(c, MODEL)).passages).toEqual([]);
    expect(as(agent, (c) => nearest(c, query, MODEL, { min: 0.8 }))).toEqual([]);
    expect(as(store.system, (c) => nearest(c, query, MODEL, { min: 0.8 })).map((x) => x.title)).toEqual(['Factura del contador']);
  });

  it('show the tasks like a new one, never itself nor a closed space', () => {
    const id = store.write(store.system, null, (c) => createTask(c, { project: 'VIAJE', title: 'Comprar el pasaje de avión' })).id;
    indexAll();
    const query = meaningOf('Comprar el pasaje de avión');
    const similar = as(agent, (c) => similarTasks(c, query, MODEL, id, 0.8));
    expect(similar.map((x) => x.key)).toEqual(['VIAJE-1', 'VIAJE-3']);
    expect(similar[0]).toMatchObject({ project_key: 'VIAJE', title: 'Comparar vuelos con escala', category: 'todo' });
    expect(as(store.system, (c) => similarTasks(c, query, MODEL, id, 0.8)).map((x) => x.key)).toContain('EMP-1');
  });

  it('keep the scores as the model gives them on a small board', () => {
    // Fewer vectors than CENTER_FROM: the raw floor is the one that counts.
    const query = meaningOf('pasaje');
    expect(as(agent, (c) => nearest(c, query, MODEL, { min: { centered: 2, raw: -1 } }))).not.toEqual([]);
    expect(as(agent, (c) => nearest(c, query, MODEL, { min: { centered: -1, raw: 2 } }))).toEqual([]);
  });

  it('stay on this computer: no copy carries them, and they change nothing of the board', () => {
    const copy = join(folder, 'copy.db');
    store.copyTo(copy);
    expect(inspectCopy(copy).fingerprint).toEqual(store.fingerprint());
    const sqlite = new DatabaseSync(copy, { readOnly: true });
    expect(sqlite.prepare('SELECT count(*) AS n FROM vectors').get()).toEqual({ n: 0 });
    sqlite.close();
  });
});

describe('a search with only some of its words', () => {
  let some: Store;
  let robot: Caller;
  beforeAll(() => {
    some = Store.create(join(folder, 'some.db'), 'Dueño');
    robot = { ...some.system, kind: 'agent', name: 'Robot', owner: false };
    some.write(some.system, null, (c) => {
      createProject(c, { key: 'CASA', name: 'Casa', space: 'personal' });
      // What is meant, without any word of the search.
      createTask(c, { project: 'CASA', title: 'Factura del contador' });
      // One word of the search each: one about nothing, one about something else.
      createTask(c, { project: 'CASA', title: 'Mapa de la tienda' });
      createTask(c, { project: 'CASA', title: 'Llantas de la tienda' });
      // Closed to agents, with a word of the search and the closest meaning of all.
      createProject(c, { key: 'EMP', name: 'Oficina', space: 'company' });
      createTask(c, { project: 'EMP', title: 'Impuestos factura contador' });
    });
    const { passages } = some.read(some.system, (c) => passagesToMake(c, MODEL));
    some.write(some.system, null, (c) => saveVectors(c, MODEL, passages.map((passage) => ({ passage, vector: meaningOf(passage.text) }))));
  });
  afterAll(() => some.close());
  const asked = (caller: Caller, noise?: number) =>
    some.read(caller, (c) => search(c, 'impuestos tienda', { meaning: { vector: meaningOf('impuestos tienda'), model: MODEL, min: 0.5, ...(noise !== undefined && { noise }) } }));

  it('put what is plainly meant above what shares a word by chance', () => {
    const hits = asked(robot);
    expect(hits[0]).toMatchObject({ title: 'Factura del contador', meaning: true });
    expect(hits.slice(1).map((hit) => hit.title)).toEqual(['Mapa de la tienda', 'Llantas de la tienda']);
    expect(hits.slice(1).every((hit) => hit.some)).toBe(true);
  });

  it('leave out what shares a word and means nothing near, once there is a floor', () => {
    expect(asked(robot, 0.2).map((hit) => hit.title)).toEqual(['Factura del contador', 'Mapa de la tienda']);
  });

  it('leave out the closed spaces before ranking, words and meaning alike', () => {
    expect(asked(robot, 0.2).map((hit) => hit.title)).not.toContain('Impuestos factura contador');
    expect(asked(some.system, 0.2)[0]).toMatchObject({ title: 'Impuestos factura contador' });
    const query = meaningOf('Impuestos de la factura del contador');
    expect(some.read(robot, (c) => similarTasks(c, query, MODEL, 'none', 0.9)).map((x) => x.key)).toEqual(['CASA-1']);
    expect(some.read(some.system, (c) => similarTasks(c, query, MODEL, 'none', 0.9)).map((x) => x.key)).toEqual(['EMP-1', 'CASA-1']);
    // Below the floor, nothing: a new task about something else gets no list.
    expect(some.read(robot, (c) => similarTasks(c, meaningOf('Cambiar las llantas del auto'), MODEL, 'none', 0.9)).map((x) => x.key)).toEqual(['CASA-3']);
    expect(some.read(robot, (c) => similarTasks(c, meaningOf('Cambiar las llantas del auto'), MODEL, 'none', 1.01))).toEqual([]);
  });
});

describe('a board with many vectors', () => {
  // All texts share most of their meaning (e0) and each has a bit of its own (e1..e60), as the real model does.
  // A short text with only the shared part comes near everything until the mean is taken away.
  const DIM = 64;
  const unit = (parts: [number, number][]) => {
    const v = new Float32Array(DIM);
    for (const [i, x] of parts) v[i] = x;
    const norm = Math.hypot(...v);
    return v.map((x) => x / norm);
  };
  let many: Store;
  const vectorOf = (title: string) => (title === 'Comodín' ? unit([[0, 1]]) : unit([[0, 3], [Number(title.slice(6)), 1]]));

  beforeAll(() => {
    many = Store.create(join(folder, 'many.db'), 'Dueño');
    many.write(many.system, null, (c) => {
      createProject(c, { key: 'MUCHO', name: 'Mucho', space: 'personal' });
      for (let i = 1; i <= 60; i++) createTask(c, { project: 'MUCHO', title: `Tarea ${i}` });
      createTask(c, { project: 'MUCHO', title: 'Comodín' });
    });
    const { passages } = many.read(many.system, (c) => passagesToMake(c, MODEL));
    many.write(many.system, null, (c) => saveVectors(c, MODEL, passages.flatMap((passage) => (passage.type === 'task' ? [{ passage, vector: vectorOf(passage.text) }] : []))));
  });
  afterAll(() => many.close());

  it('compare them without what all of them share', () => {
    const query = unit([[0, 3], [7, 0.4]]);
    const raw = (v: Float32Array) => v.reduce((sum, x, i) => sum + x * query[i]!, 0);
    // As the model gives them, the shared one would win.
    expect(raw(vectorOf('Comodín'))).toBeGreaterThan(raw(vectorOf('Tarea 7')));
    const found = many.read(many.system, (c) => nearest(c, query, MODEL, { limit: 2 }));
    expect(found[0]).toMatchObject({ title: 'Tarea 7' });
    expect(found[0]!.score).toBeGreaterThan(0.9);
    expect(found[1]!.score).toBeLessThan(0.5);
    // The centered floor is the one that counts now.
    expect(many.read(many.system, (c) => nearest(c, query, MODEL, { min: { centered: 0.9, raw: -1 } })).map((x) => x.title)).toEqual(['Tarea 7']);
  });
});
