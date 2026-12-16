import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createClient } from '@task-board/core';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FAKE, fakeJira } from '../../../packages/connectors/tests/fake-jira.ts';
import { fails, server, testBoard, type TestBoard } from './helpers.ts';

const { initialize, restore, startServer } = server;

let fake: Awaited<ReturnType<typeof fakeJira>>;
let board: TestBoard;
const SPRINT = { id: 42, name: 'Sprint 42', state: 'active', endDate: '2030-01-18T17:00:00.000-0500' };

beforeEach(async () => {
  fake = await fakeJira([{ key: 'AC-1', title: 'Tarea secreta de la empresa', sprints: [SPRINT] }]);
  board = await testBoard(fake.hosts);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await board.close();
  await fake.close();
});

/** Every file under a folder that has the text inside. */
const holding = (folder: string, text: string): string[] =>
  readdirSync(folder, { recursive: true, withFileTypes: true }).filter((x) => x.isFile() && readFileSync(join(x.parentPath, x.name)).includes(text)).map((x) => x.name).sort();

it('connects, reads and keeps the key and the tasks in their own private files', async () => {
  const logs = [vi.spyOn(console, 'log'), vi.spyOn(console, 'error')];
  expect(await board.owner.jira()).toBeNull();
  const state = await board.owner.connectJira({ ...FAKE, expires_on: '2031-01-01' });
  expect(state).toMatchObject({ site: 'acme', expires_on: '2031-01-01', error: null, sprints: [{ name: 'Sprint 42' }], items: [{ key: 'AC-1', sprint: '42' }] });
  expect(JSON.stringify(state)).not.toContain(FAKE.token);
  const project = (await board.owner.project(state.project_id)).project;
  expect(project).toMatchObject({ key: 'ACME', name: 'Acme', origin: 'jira' });
  expect((await board.owner.spaces()).find((x) => x.id === project.space_id)?.agents_can_read).toBe(false);
  await fails(board.owner.connectJira(FAKE), 'jira_on');

  expect(holding(board.data, FAKE.token)).toEqual(['jira.json']);
  expect(holding(board.data, 'Tarea secreta')).toEqual(['jira-tasks.json']);
  for (const file of ['jira.json', 'jira-tasks.json']) expect(statSync(join(board.data, file)).mode & 0o777).toBe(0o600);
  expect(logs.flatMap((log) => log.mock.calls)).toEqual([]);
});

it('uses the project that was waiting for Jira', async () => {
  const waiting = await board.owner.createProject({ key: 'BP', name: 'Empresa', space: 'company', origin: 'jira' });
  expect((await board.owner.connectJira(FAKE)).project_id).toBe(waiting.id);
});

it('is closed to agents, and its events say nothing', async () => {
  await board.owner.connectJira(FAKE);
  const { agent } = board;
  for (const call of [() => agent.jira(), () => agent.connectJira(FAKE), () => agent.setJiraToken({ token: FAKE.token }), () => agent.readJira(), () => agent.removeJira(), () => agent.restoreJira()]) await fails(call(), 'owner_only');
  expect((await board.agent.history({ limit: 200 })).filter((e) => e.entity_type === 'connection')).toEqual([]);
  expect(await board.agent.search('secreta')).toEqual([]);
  expect((await board.owner.history()).find((e) => e.entity_type === 'connection')).toMatchObject({ op: 'connected', changes: {}, project_id: null });
});

it('saves nothing when the site, the key or Jira fail', async () => {
  await fails(board.owner.connectJira({ ...FAKE, site: 'nobody' }), 'jira_site');
  await fails(board.owner.connectJira({ ...FAKE, site: 'https://example.com' }), 'jira_site');
  await fails(board.owner.connectJira({ ...FAKE, token: 'another-wrong-key' }), 'jira_key');
  fake.down = true;
  await fails(board.owner.connectJira(FAKE), 'jira_down');
  expect(await board.owner.jira()).toBeNull();
  expect(existsSync(join(board.data, 'jira.json'))).toBe(false);
  expect(await board.owner.projects()).toEqual([]);
  await fails(board.owner.readJira(), 'jira_off');
});

it('keeps the last tasks when Jira is silent or the key expires, until it answers or the key changes', async () => {
  const first = await board.owner.connectJira(FAKE);
  const seen = (await board.owner.history()).length;
  await board.owner.readJira();
  expect((await board.owner.history()).length).toBe(seen);
  fake.down = true;
  expect(await board.owner.readJira()).toMatchObject({ error: 'down', items: first.items });
  fake.down = false;
  fake.issues.push({ key: 'AC-2', title: 'Otra' });
  expect(await board.owner.readJira()).toMatchObject({ error: null, items: { length: 2 } });

  fake.token = 'the-next-fake-key';
  expect(await board.owner.readJira()).toMatchObject({ error: 'key', items: { length: 2 } });
  await fails(board.owner.setJiraToken({ token: 'another-wrong-key' }), 'jira_key');
  expect(await board.owner.setJiraToken({ token: fake.token, expires_on: '2032-01-01' })).toMatchObject({ error: null, expires_on: '2032-01-01', connected_at: first.connected_at });
});

it('removes everything that arrived, and the undo reads it again', async () => {
  await board.owner.connectJira(FAKE);
  await board.owner.removeJira();
  expect(await board.owner.jira()).toBeNull();
  expect([...holding(board.data, FAKE.token), ...holding(board.data, 'Tarea secreta')]).toEqual([]);
  expect(await board.owner.restoreJira()).toMatchObject({ items: [{ key: 'AC-1' }] });
  await fails(board.owner.restoreJira(), 'jira_on');
});

it('stays after a restart and out of every copy, which restores without it', async () => {
  const { project_id } = await board.owner.connectJira(FAKE);
  await board.owner.setPassphrase({ passphrase: 'una clave de prueba larga' });
  await board.owner.createBackup();
  const restored = join(board.folder, 'restored');
  await restore(board.copies, restored, { passphrase: 'una clave de prueba larga' });
  expect(readdirSync(restored).filter((name) => name.startsWith('jira'))).toEqual([]);
  expect([...holding(restored, FAKE.token), ...holding(restored, 'Tarea secreta')]).toEqual([]);

  await board.server.close();
  board.server = await startServer({ data: board.data, port: 0, jira: fake.hosts });
  const again = createClient({ url: board.server.url, token: board.ownerToken });
  expect(await again.jira()).toMatchObject({ project_id, items: [{ key: 'AC-1' }] });
});

it('keeps the order of columns he gave, after a new key and a restart, and only for the owner', async () => {
  await board.owner.connectJira(FAKE);
  const order = ['Tareas por hacer', 'En curso', 'Finalizada'];
  expect(await board.owner.setJiraOrder(order)).toMatchObject({ order, column_names: { 42: ['Tareas por hacer', 'new', 'Finalizada'] } });
  await fails(board.agent.setJiraOrder(null), 'owner_only');
  expect(await board.owner.setJiraToken({ token: FAKE.token })).toMatchObject({ order });
  await board.server.close();
  board.server = await startServer({ data: board.data, port: 0, jira: fake.hosts });
  const again = createClient({ url: board.server.url, token: board.ownerToken });
  expect(await again.jira()).toMatchObject({ order });
  expect(await again.setJiraOrder(null)).toMatchObject({ order: null, column_names: {} });
  expect(fake.requests.every((request) => request.startsWith('GET '))).toBe(true);
});

it('does not give the tasks of one board to another that took its folder', async () => {
  await board.owner.connectJira(FAKE);
  await board.server.close();
  for (const name of readdirSync(board.data)) if (name.startsWith('board.db')) rmSync(join(board.data, name));
  const { code } = initialize(board.data, 'Otra');
  board.server = await startServer({ data: board.data, port: 0, jira: fake.hosts });
  const { token } = await createClient({ url: board.server.url }).pair({ code, device_name: 'Prueba' });
  expect(await createClient({ url: board.server.url, token }).jira()).toBeNull();
  expect(existsSync(join(board.data, 'jira.json'))).toBe(false);
});

it('reads a list kept by a version before, and looks for the development panel on the next reading', async () => {
  await board.owner.connectJira(FAKE);
  await board.server.close();
  const key = join(board.data, 'jira.json');
  const tasks = join(board.data, 'jira-tasks.json');
  const { dev_field: _, ...link } = JSON.parse(readFileSync(key, 'utf8'));
  writeFileSync(key, JSON.stringify(link));
  const before = JSON.parse(readFileSync(tasks, 'utf8'));
  const old = before.items.map(({ key, title, url, status, category, due_date, updated_at, parent_key, sprint }: Record<string, unknown>) => ({ key, title, url, status, category, due_date, updated_at, parent_key, sprint }));
  writeFileSync(tasks, JSON.stringify({ ...before, items: old }));
  fake.requests = [];
  board.server = await startServer({ data: board.data, port: 0, jira: fake.hosts });
  const again = createClient({ url: board.server.url, token: board.ownerToken });
  // Before Jira answers, what was kept, with what it lacks said as unknown.
  fake.down = true;
  expect((await again.jira())?.items[0]).toMatchObject({ key: 'AC-1', mine: true, type: { kind: 'task', name: '' }, assignee: null, since: old[0].updated_at, code: null, column: null });
  fake.down = false;
  expect((await again.readJira()).items[0]).toMatchObject({ type: { kind: 'task', name: 'Tarea' }, assignee: 'Ana' });
  expect(JSON.parse(readFileSync(key, 'utf8')).dev_field).toBe('customfield_10000');
  fake.requests = [];
  await again.readJira();
  expect(fake.requests.filter((x) => x.includes('/field'))).toEqual([]);
});
