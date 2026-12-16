import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { floorsOf } from '../src/meaning.ts';
import { fakeEmbedder, testBoard, type TestBoard } from './helpers.ts';

describe('search by meaning', () => {
  let board: TestBoard;
  const model = fakeEmbedder();
  beforeAll(async () => {
    board = await testBoard(undefined, model);
    const { owner } = board;
    // Company work, closed to agents: its task is the one that means most like «pasaje».
    await owner.createProject({ key: 'EMP', name: 'Oficina', space: 'company' });
    await owner.createTask({ project: 'EMP', title: 'Pasaje', description: 'Viaje a Lima del directorio' });
    await owner.createProject({ key: 'VIAJE', name: 'Vacaciones', space: 'personal' });
    await owner.createTask({ project: 'VIAJE', title: 'Comparar vuelos con escala' });
    await owner.createTask({ project: 'VIAJE', title: 'Revisar el carro' });
    await board.server.meaning.index();
  });
  afterAll(() => board.close());

  it('says where it runs, and only the owner sees how many texts there are', async () => {
    const status = await board.owner.meaning();
    expect(status).toEqual({ state: 'ready', model: 'ideas@1', device: 'cuda: Prueba', done: status.total, total: expect.any(Number) });
    expect(status.total).toBeGreaterThanOrEqual(5);
    expect(await board.agent.meaning()).toEqual({ state: 'ready', model: 'ideas@1', device: 'cuda: Prueba' });
  });

  it('finds what means the same, and nothing of a space the caller cannot read', async () => {
    expect((await board.owner.search('pasaje')).map((hit) => hit.title)).toEqual(['Pasaje', 'Comparar vuelos con escala']);
    const hits = await board.agent.search('pasaje');
    expect(hits).toEqual([{ type: 'task', id: expect.any(String), project_key: 'VIAJE', task_key: 'VIAJE-1', title: 'Comparar vuelos con escala', excerpt: '', meaning: true }]);
    // The question is read as a question, and the board as texts.
    expect(model.asked.find((x) => x.texts[0] === 'pasaje')?.kind).toBe('query');
    expect(model.asked.some((x) => x.kind === 'passage' && x.texts.includes('Comparar vuelos con escala'))).toBe(true);
  });

  it('tells the one open task like a title still being written, and saves nothing', async () => {
    const before = (await board.owner.meaning()).total;
    expect(await board.agent.similarTo('Comprar el pasaje de avión')).toEqual([{ key: 'VIAJE-1', project_key: 'VIAJE', title: 'Comparar vuelos con escala', category: 'todo', score: expect.any(Number) }]);
    // One line under the title: only the closest, of what this caller reads.
    expect(await board.owner.similarTo('Comprar el pasaje de avión')).toHaveLength(1);
    expect(await board.owner.similarTo('ab')).toEqual([]);
    expect((await board.owner.meaning()).total).toBe(before);
  });

  it('gives a new task the ones like it, only of spaces its author reads', async () => {
    const task = await board.agent.createTask({ project: 'VIAJE', title: 'Comprar el pasaje de avión' });
    expect(task.similar).toEqual([{ key: 'VIAJE-1', project_key: 'VIAJE', title: 'Comparar vuelos con escala', category: 'todo', score: expect.any(Number) }]);
    // A new task is put to the model as one to compare with the others, not as a search.
    expect(model.asked.some((x) => x.kind === 'same' && x.texts[0]!.startsWith('Comprar el pasaje de avión'))).toBe(true);
    await board.server.meaning.index();
    expect((await board.owner.createTask({ project: 'VIAJE', title: 'Pasaje de vuelta' })).similar!.map((x) => x.key)).toEqual(['EMP-1', 'VIAJE-1', 'VIAJE-3']);
  });

  it('makes the vectors of what changes by itself', async () => {
    await board.server.meaning.index();
    const before = (await board.owner.meaning()).total!;
    await board.owner.createTask({ project: 'VIAJE', title: 'Cambiar las llantas' });
    await board.server.meaning.index();
    expect(await board.owner.meaning()).toMatchObject({ state: 'ready', done: before + 1, total: before + 1 });
    expect((await board.agent.search('auto')).map((hit) => hit.title)).toEqual(['Revisar el carro', 'Cambiar las llantas']);
  });
});

describe('without the component', () => {
  let board: TestBoard;
  beforeAll(async () => {
    board = await testBoard();
    await board.owner.createProject({ key: 'VIAJE', name: 'Vacaciones', space: 'personal' });
  });
  afterAll(() => board.close());

  it('searches by words, says so, and gives no similar tasks', async () => {
    expect(await board.agent.meaning()).toEqual({ state: 'off', model: null, device: null });
    expect(await board.owner.createTask({ project: 'VIAJE', title: 'Comparar vuelos' })).not.toHaveProperty('similar');
    expect((await board.agent.search('vuelos')).map((hit) => hit.title)).toEqual(['Comparar vuelos']);
    expect(await board.owner.similarTo('Comparar vuelos baratos')).toEqual([]);
  });
});

describe('the floors of each model', () => {
  it('are the measured ones, and those of the first model for one not measured', () => {
    expect(floorsOf('multilingual-e5-large-instruct-q8_0@2fa4f519b83e').similar).toEqual({ centered: 0.32, raw: 0.865 });
    expect(floorsOf('otro@1')).toEqual(floorsOf('multilingual-e5-small-q8_0@e011debc1208'));
    for (const floors of [floorsOf('multilingual-e5-large-instruct-q8_0'), floorsOf('otro')]) {
      // What shares a word must mean less than a search does to count, and a copy of a task more.
      expect(floors.noise.centered).toBeLessThan(floors.search.centered);
      expect(floors.similar.centered).toBeGreaterThan(floors.search.centered);
      // «Ya hay una parecida» is one line while writing: stricter than the list after saving.
      expect(floors.twin.centered).toBeGreaterThan(floors.similar.centered);
      expect(floors.twin.raw).toBeGreaterThan(floors.similar.raw);
    }
  });
});
