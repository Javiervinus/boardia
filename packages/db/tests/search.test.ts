import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { JiraState } from '@task-board/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blockTask, closeTask, createProject, createTask, patchProject, patchTask, search, setTaskNote, Store, type Ctx } from '../src/index.ts';

const folder = mkdtempSync(join(tmpdir(), 'task-board-search-'));
let store: Store;
const find = (text: string, jira?: JiraState) => store.read(store.system, (c: Ctx) => search(c, text, { jira }));
const titles = (text: string, jira?: JiraState) => find(text, jira).map((hit) => hit.title);

beforeAll(() => {
  store = Store.create(join(folder, 'board.db'), 'Dueño');
  store.write(store.system, null, (c) => {
    createProject(c, { key: 'FARO', name: 'El Faro', space: 'personal' });
    createProject(c, { key: 'CAFE', name: 'Cafetería', space: 'personal' });
    createTask(c, { project: 'FARO', title: 'Renovar el dominio', description: 'Pagar con la tarjeta de la empresa' });
    createTask(c, { project: 'FARO', title: 'Página de condiciones', for_launch: true });
    createTask(c, { project: 'FARO', title: 'Llamar al proveedor' });
    createTask(c, { project: 'CAFE', title: 'Comprar granos' });
    createTask(c, { project: 'CAFE', title: 'Hecha en casa' });
    blockTask(c, 'FARO-3', { reason: 'Faltan el teléfono y el correo' });
    setTaskNote(c, 'CAFE-1', 'Quedé en el tostador de la esquina');
    closeTask(c, 'CAFE-1', 'done', {});
    // A project renamed and with a new code is still found by what it was called.
    createTask(c, { project: 'CAFE', title: 'Otra' });
    patchProject(c, 'CAFE', { name: 'Tostadora', key: 'TOST' });
    patchTask(c, 'FARO-2', { for_launch: true });
    createProject(c, { key: 'VIAJE', name: 'Viaje', space: 'personal' });
    createTask(c, { project: 'VIAJE', title: 'Comparar vuelos a Quito' });
    createTask(c, { project: 'VIAJE', title: 'Revisar el camión de la mudanza' });
    createTask(c, { project: 'VIAJE', title: 'Hacer la conciliación del mes', description: 'Con las reuniones de enero' });
    // A task to do with a part of it moving counts as started.
    createTask(c, { project: 'VIAJE', title: 'Preparar maletas' });
    createTask(c, { project: 'VIAJE', title: 'Comprar candados', parent: 'VIAJE-4', status: 'doing' });
  });
});
afterAll(() => {
  store.close();
  rmSync(folder, { recursive: true });
});

describe('search', () => {
  it('finds by every word, the start of a word too', () => {
    expect(titles('renov domin')).toEqual(['Renovar el dominio']);
    expect(titles('tarjeta empresa')).toEqual(['Renovar el dominio']);
  });

  it('forgives slips of the finger', () => {
    expect(titles('renovra dominoi')).toEqual(['Renovar el dominio']);
    expect(titles('proovedor')).toEqual(['Llamar al proveedor']);
  });

  it('with nothing for every word, tries some, and says so', () => {
    const hits = find('dominio gratis');
    expect(hits.map((hit) => hit.title)).toEqual(['Renovar el dominio']);
    expect(hits[0]!.some).toBe(true);
    expect(find('dominio')[0]!.some).toBeUndefined();
  });

  it('finds the reason a task waits, and its note', () => {
    expect(find('telefono')).toMatchObject([{ task_key: 'FARO-3', excerpt: 'Faltan el teléfono y el correo' }]);
    expect(find('tostador esquina')).toMatchObject([{ task_key: 'TOST-1', excerpt: 'Quedé en el tostador de la esquina' }]);
  });

  it('finds a project by the name and code it had', () => {
    expect(find('cafeteria')).toMatchObject([{ type: 'project', title: 'Tostadora' }]);
    expect(find('CAFE')).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'project', project_key: 'TOST' })]));
  });

  it('reads filters in words', () => {
    expect(titles('bloqueadas')).toEqual(['Llamar al proveedor']);
    expect(titles('para lanzar')).toEqual(['Página de condiciones']);
    expect(titles('pendientes de Tostadora').sort()).toEqual(['Hecha en casa', 'Otra']);
    expect(titles('pendientes de cafeteria').sort()).toEqual(['Hecha en casa', 'Otra']);
    expect(titles('hechas esta semana')).toEqual(['Comprar granos']);
    expect(titles('granos hechas')).toEqual(['Comprar granos']);
    expect(titles('bloqueadas de Tostadora')).toEqual([]);
  });

  it('finds the plural by the singular and back, also with accents', () => {
    expect(titles('vuelo')).toEqual(['Comparar vuelos a Quito']);
    expect(titles('vuelos quito')).toEqual(['Comparar vuelos a Quito']);
    expect(titles('camiones')).toEqual(['Revisar el camión de la mudanza']);
    expect(titles('conciliar')).toEqual(['Hacer la conciliación del mes']);
    expect(titles('reunión')).toEqual(['Hacer la conciliación del mes']);
    expect(find('teléfonos')).toMatchObject([{ task_key: 'FARO-3', excerpt: 'Faltan el teléfono y el correo' }]);
  });

  it('tells started tasks from the ones still to do', () => {
    expect(titles('empezadas de Viaje').sort()).toEqual(['Comprar candados', 'Preparar maletas']);
    expect(titles('por hacer de Viaje').sort()).toEqual(['Comparar vuelos a Quito', 'Hacer la conciliación del mes', 'Revisar el camión de la mudanza']);
  });

  it('takes a filter word as part of a title when the filter leaves nothing', () => {
    expect(titles('Hecha en casa')).toEqual(['Hecha en casa']);
  });

  it('finds the tasks of Jira, only in a project the caller reads', () => {
    const projectId = store.read(store.system, (c) => search(c, 'faro')).find((hit) => hit.type === 'project')!.id;
    const item = { url: 'https://example.atlassian.net/browse/ACME-7', due_date: null, updated_at: '2026-01-01T00:00:00Z', parent_key: null, sprint: null, status_id: '1', column: null, type: { kind: 'task', name: 'Tarea' }, assignee: null, mine: true, since: '2026-01-01T00:00:00Z', code: null } as const;
    const jira = { project_id: projectId, items: [{ ...item, key: 'ACME-7', title: 'Revisar el informe mensual', status: 'En curso', category: 'doing' }] } as unknown as JiraState;
    expect(find('informe mensaul', jira)).toMatchObject([{ type: 'jira', id: 'ACME-7', task_key: 'ACME-7', project_key: 'FARO' }]);
    expect(find('informe')).toEqual([]);
  });
});
