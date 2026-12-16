import { projectKeyFor, type ApiClient, type Project } from '@task-board/core';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { FAKE, fakeJira } from '../../../packages/connectors/tests/fake-jira.ts';
import { fails, testBoard, type TestBoard } from './helpers.ts';

let fake: Awaited<ReturnType<typeof fakeJira>>;
let board: TestBoard;
let owner: ApiClient;
beforeEach(async () => {
  fake = await fakeJira([]);
  board = await testBoard(fake.hosts);
  owner = board.owner;
});
afterEach(async () => {
  await board.close();
  await fake.close();
});

const names = async (archived = false) => (await owner.spaces({ archived })).map((x) => x.name);
const keys = (list: Project[]) => list.map((x) => x.key);

it('makes, names, orders and hides folders, only for the owner', async () => {
  await fails(board.agent.createSpace({ name: 'Clientes' }), 'owner_only');
  const made = await owner.createSpace({ name: ' Diseño y más ', agents_can_read: false });
  expect(made).toMatchObject({ name: 'Diseño y más', slug: 'diseno-y-mas', archived_at: null });
  await fails(owner.createSpace({ name: 'diseño Y más' }), 'duplicate');
  await fails(owner.patchSpace(made.id, { name: 'Personal' }), 'duplicate');
  await owner.patchSpace(made.id, { before: 'freelance', name: 'Estudio' });
  expect(await names()).toEqual(['Empresa', 'Estudio', 'Freelance', 'Personal']);
  await owner.patchSpace('Estudio', { after: 'personal' });
  expect((await names()).at(-1)).toBe('Estudio');
  expect((await board.agent.spaces()).map((x) => x.name)).toEqual(['Freelance', 'Personal']);
});

it('archives a folder with its projects and brings back exactly those', async () => {
  for (const key of ['UNO', 'DOS', 'TRES']) await owner.createProject({ key, name: key, space: 'freelance' });
  await owner.createTask({ project: 'DOS', title: 'Sigue' });
  await owner.archiveProject('UNO');
  await fails(board.agent.archiveSpace('freelance'), 'owner_only');
  await owner.archiveSpace('freelance');
  expect([await names(), await names(true)]).toEqual([['Empresa', 'Personal'], ['Freelance']]);
  expect([await owner.projects(), await owner.tasks()]).toEqual([[], []]);
  expect(await owner.shelf()).toMatchObject({ folders: [{ name: 'Freelance', projects: 2 }], projects: [{ project: { key: 'UNO' }, tasks: 0 }] });
  await fails(owner.createProject({ name: 'Nuevo', space: 'freelance' }), 'archived');
  await fails(owner.patchSpace('freelance', { name: 'Otra' }), 'archived');

  await owner.restoreSpace('freelance');
  expect(await names()).toEqual(['Empresa', 'Freelance', 'Personal']);
  expect([keys(await owner.projects()), keys(await owner.projects({ archived: true }))]).toEqual([['DOS', 'TRES'], ['UNO']]);
  expect((await owner.tasks()).map((x) => x.key)).toEqual(['DOS-1']);

  await owner.archiveSpace('freelance');
  expect(await owner.restoreProject('UNO')).toMatchObject({ space: 'Freelance', archived_at: null });
  expect([await names(true), keys(await owner.projects())]).toEqual([[], ['UNO']]);
  expect((await owner.shelf()).projects.map((x) => [x.project.key, x.tasks]).sort()).toEqual([['DOS', 1], ['TRES', 0]]);
  await owner.archiveSpace('empresa');
  await owner.archiveSpace('personal');
  await fails(owner.archiveSpace('freelance'), 'last_space');
});

it('orders projects and changes their folder', async () => {
  for (const key of ['UNO', 'DOS', 'TRES']) await owner.createProject({ key, name: key, space: 'personal' });
  await owner.patchProject('TRES', { before: 'UNO' });
  expect(keys(await owner.projects())).toEqual(['TRES', 'UNO', 'DOS']);
  expect(await owner.patchProject('TRES', { space: 'freelance' })).toMatchObject({ space: 'Freelance' });
  expect(keys(await owner.projects())).toEqual(['UNO', 'DOS', 'TRES']);
  await owner.patchProject('TRES', { space: 'personal', before: 'DOS' });
  expect(keys(await owner.projects())).toEqual(['UNO', 'TRES', 'DOS']);
});

it('takes the code from the name, and tells whose a taken one is', async () => {
  const key = (name: string, ...taken: string[]) => projectKeyFor(name, (one) => taken.includes(one));
  expect([key('Feria de diseño'), key('El ñandú de la casa'), key('Los 3'), key('2048'), key('Contabilidad')]).toEqual(['FERIA', 'NANDU', 'LOS', 'PROY', 'CONTABILI']);
  expect(key('Contabilidad', 'CONTABILI')).toBe('CONTABILI2');

  const first = await owner.createProject({ name: 'Feria de diseño', space: 'company' });
  const task = await owner.createTask({ project: 'FERIA', title: 'Una', former_keys: ['VIEJO-9'] });
  await owner.patchProject('FERIA', { key: 'EXPO' });
  expect((await owner.createProject({ name: 'La feria', space: 'personal' })).key).toBe('FERIA2');
  expect((await board.agent.createProject({ name: 'Viejo', space: 'personal' })).key).toBe('VIEJO2');
  const taken = async (api: ApiClient) => Object.fromEntries((await api.projectKeys()).map((x) => [x.key, x.name]));
  expect(await taken(owner)).toEqual({ EXPO: first.name, FERIA: first.name, FERIA2: 'La feria', VIEJO: null, VIEJO2: 'Viejo' });
  expect(await taken(board.agent)).toEqual({ EXPO: null, FERIA: null, FERIA2: 'La feria', VIEJO: null, VIEJO2: 'Viejo' });
  expect(task.key).toBe('FERIA-1');
});

it('moves several tasks with their subtasks, all or none, and gives back their keys', async () => {
  for (const key of ['UNO', 'DOS']) await owner.createProject({ key, name: key, space: 'personal' });
  await owner.createProject({ key: 'OTRO', name: 'Otro', space: 'freelance' });
  const a = await owner.createTask({ project: 'UNO', title: 'A' });
  const sub = await owner.createTask({ parent: a.key, title: 'A1' });
  const b = await owner.createTask({ project: 'DOS', title: 'B' });
  await owner.createTask({ project: 'OTRO', title: 'Ya estaba' });

  await fails(owner.moveTasks([{ task: a.key, project: 'OTRO' }, { task: 'NADA-1', project: 'OTRO' }]), 'not_found');
  await fails(owner.moveTasks([{ task: b.key, project: 'OTRO' }, { task: sub.key, project: 'OTRO' }]), 'subtask_alone');
  expect((await owner.tasks({ project: 'OTRO' })).length).toBe(1);

  const moved = await board.agent.moveTasks([a, sub, b, a].map((x) => ({ task: x.key, project: 'OTRO' })));
  expect([moved.tasks.map((x) => x.key), moved.subtasks]).toEqual([['OTRO-2', 'OTRO-4'], 1]);
  expect((await owner.task('UNO-2')).task).toMatchObject({ key: 'OTRO-3', parent: { key: 'OTRO-2' } });

  const back = await owner.moveTasks([{ task: a.id, project: 'UNO' }, { task: b.id, project: 'DOS' }]);
  expect(back.tasks.map((x) => [x.key, x.former_keys])).toEqual([['UNO-1', ['OTRO-2']], ['DOS-1', ['OTRO-4']]]);
  expect((await owner.task('OTRO-3')).task.key).toBe('UNO-2');
  expect((await owner.createTask({ project: 'UNO', title: 'Nueva' })).key).toBe('UNO-3');

  await owner.patchTask(b.id, { for_launch: true });
  await fails(board.agent.moveTasks([{ task: a.id, project: 'OTRO' }, { task: b.id, project: 'OTRO' }]), 'launch_owner_only');
});

it('moves eighty tasks fast', async () => {
  for (const key of ['UNO', 'DOS']) await owner.createProject({ key, name: key, space: 'personal' });
  const list = [];
  for (let n = 0; n < 80; n++) list.push({ task: (await owner.createTask({ project: 'UNO', title: `Tarea ${n}` })).id, project: 'DOS' });
  const start = performance.now();
  expect((await owner.moveTasks(list)).tasks).toHaveLength(80);
  expect(performance.now() - start).toBeLessThan(1000);
});

it('keeps what comes from Jira in its folder, away from the agents', async () => {
  const { project_id } = await owner.connectJira(FAKE);
  await fails(owner.patchProject(project_id, { space: 'personal' }), 'external_stays');
  await fails(owner.patchProject(project_id, { origin: 'local' }), 'external_linked');
  await fails(owner.archiveProject(project_id), 'external_linked');
  await fails(owner.patchSpace('company', { agents_can_read: true }), 'external_space');
  await fails(owner.archiveSpace('company'), 'external_space');
  expect((await owner.patchSpace('company', { name: 'Trabajo' })).name).toBe('Trabajo');
  await owner.removeJira();
  expect((await owner.patchProject(project_id, { origin: 'local' })).origin).toBe('local');
  expect((await owner.patchSpace('company', { agents_can_read: true })).agents_can_read).toBe(true);
});

it('puts the first project of a board where the agents see it', async () => {
  expect(await owner.createProject({ name: 'Primero' })).toMatchObject({ space: 'Personal' });
  expect(keys(await board.agent.projects())).toEqual(['PRIMERO']);
});

it('puts the first project in another folder when Personal is away from the agents', async () => {
  await owner.patchSpace('personal', { agents_can_read: false });
  expect(await board.agent.createProject({ name: 'Primero' })).toMatchObject({ space: 'Freelance' });
});

it('gives an agent no folder that it cannot see', async () => {
  for (const space of ['personal', 'freelance']) await owner.patchSpace(space, { agents_can_read: false });
  await fails(board.agent.createProject({ name: 'Primero' }), 'not_found');
  expect(await owner.projects()).toEqual([]);
});

it('obeys the folder that he chooses, also for the first project', async () => {
  expect(await owner.createProject({ name: 'Cerrado', space: 'company' })).toMatchObject({ space: 'Empresa' });
  expect(await board.agent.projects()).toEqual([]);
  await fails(board.agent.project('CERRADO'), 'not_found');
  await fails(board.agent.createProject({ name: 'Otro', space: 'company' }), 'not_found');
});

it('changes nothing in a board that already has projects', async () => {
  await owner.createProject({ name: 'Cerrado', space: 'company' });
  expect(await owner.createProject({ name: 'Segundo' })).toMatchObject({ space: 'Personal' });
  // «Personal» stays the usual folder even when the agents do not see it, as before.
  await owner.patchSpace('personal', { agents_can_read: false, before: 'company' });
  expect(await owner.createProject({ name: 'Tercero' })).toMatchObject({ space: 'Personal' });
  await fails(board.agent.createProject({ name: 'Cuarto' }), 'not_found');
  await owner.archiveSpace('personal');
  await fails(owner.createProject({ name: 'Quinto' }), 'archived');
  expect((await owner.projects()).map((x) => [x.key, x.space])).toEqual([['CERRADO', 'Empresa']]);
});
