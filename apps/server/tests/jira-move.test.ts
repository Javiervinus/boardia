import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createClient, type ApiClient } from '@task-board/core';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { FAKE, fakeJira, type FakeIssue } from '../../../packages/connectors/tests/fake-jira.ts';
import { fails, server, testBoard, type TestBoard } from './helpers.ts';

const { restore, startServer } = server;

let fake: Awaited<ReturnType<typeof fakeJira>>;
let board: TestBoard;
const TODO = { id: '1', name: 'Por hacer', state: 'new' } as const;
const DOING = { id: '3', name: 'En curso', state: 'indeterminate' } as const;
const DONE = { id: '9', name: 'Listo', state: 'done' } as const;

const task = (key: string, more: Partial<FakeIssue> = {}): FakeIssue => ({
  key,
  title: 'Tarea secreta de la empresa',
  statusId: '1',
  status: 'Por hacer',
  sprints: [{ id: 42, name: 'Sprint 42', state: 'active' }],
  transitions: [
    { id: '21', to: DOING },
    { id: '11', to: TODO },
    { id: '31', to: DONE, required: true },
    { id: '41', to: { id: '7', name: 'Bloqueada', state: 'indeterminate' }, hasScreen: true },
  ],
  ...more,
});
const FORWARD = { transition: '21', from: '1', to: '3' };
const BACK = { transition: '11', from: '3', to: '1' };

beforeEach(async () => {
  fake = await fakeJira([task('AC-1'), task('AC-2'), task('AC-9', { other: true }), task('AC-5', { other: true, subtaskOf: 'AC-1', sprints: undefined })]);
  board = await testBoard(fake.hosts);
  await board.owner.connectJira(FAKE);
});
afterEach(async () => {
  await board.close();
  await fake.close();
});

const posts = () => fake.requests.filter((x) => !x.startsWith('GET '));
const log = () => JSON.parse(readFileSync(join(board.data, 'jira-log.json'), 'utf8')) as Record<string, unknown>[];
const holding = (folder: string, text: string): string[] =>
  readdirSync(folder, { recursive: true, withFileTypes: true }).filter((x) => x.isFile() && readFileSync(join(x.parentPath, x.name)).includes(text)).map((x) => x.name);
/** A key of `tb`, paired like the program does. */
async function tbKey(): Promise<ApiClient> {
  const { code } = await board.owner.pairingCode();
  const { token } = await createClient({ url: board.server.url }).pair({ code, device_name: 'Terminal', program: 'tb' });
  expect(token.startsWith('tb_cli_')).toBe(true);
  return createClient({ url: board.server.url, token });
}
async function restartWithHome(state: string): Promise<ApiClient> {
  await board.server.close();
  const file = join(board.data, 'home.json');
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), state }));
  board.server = await startServer({ data: board.data, port: 0, backup: { destination: board.copies }, jira: fake.hosts });
  return createClient({ url: board.server.url, token: board.ownerToken });
}

it('moves a task with one request, says how it is now and writes a line without names', async () => {
  expect((await board.owner.jira())?.writes).toBe(false);
  expect((await board.owner.setJiraWrites(true)).writes).toBe(true);
  const { issue } = await board.owner.moveJira('AC-1', FORWARD);
  expect(issue).toMatchObject({ key: 'AC-1', status: { id: '3', name: 'En curso', category: 'doing' } });
  expect(fake.writes).toEqual([{ path: 'issue/AC-1/transitions', body: '{"transition":{"id":"21"}}' }]);
  const moved = (await board.owner.jira())?.items.find((x) => x.key === 'AC-1');
  expect(moved).toMatchObject({ status: 'En curso', category: 'doing' });
  // Read again right after: its days in the column start now.
  expect(Date.now() - Date.parse(moved?.since ?? '')).toBeLessThan(60_000);
  await board.owner.moveJira('AC-1', { ...BACK, undo: true });

  expect(log().map(({ at, ...rest }) => rest)).toEqual([
    { kind: 'move', device: 'Prueba', key: 'AC-1', from: '1', to: '3', transition: '21', undo: false, result: 'moved' },
    { kind: 'move', device: 'Prueba', key: 'AC-1', from: '3', to: '1', transition: '11', undo: true, result: 'moved' },
  ]);
  expect(statSync(join(board.data, 'jira-log.json')).mode & 0o777).toBe(0o600);
  for (const text of ['Tarea secreta', 'En curso', 'Ana', FAKE.email]) expect(holding(board.data, text).filter((x) => x === 'jira-log.json')).toEqual([]);
  expect(holding(board.data, FAKE.token)).toEqual(['jira.json']);
});

it('does not write when any of the five locks is closed', async () => {
  await board.owner.setJiraWrites(true);
  // An agent, and the key of tb even being the owner.
  await fails(board.agent.moveJira('AC-1', FORWARD), 'owner_only');
  const tb = await tbKey();
  await fails(tb.moveJira('AC-1', FORWARD), 'jira_app_only');
  await fails(tb.jiraIssue('AC-1'), 'jira_app_only');
  // A task that is not in the list, a move Jira does not offer, one it offers with a screen or with fields, and a state that changed.
  await fails(board.owner.moveJira('AC-9', FORWARD), 'not_found');
  // A subtask of someone else under a task of the owner: it is in the list and opens, and it does not move.
  expect((await board.owner.jira())?.items.find((x) => x.key === 'AC-5')).toMatchObject({ mine: false, assignee: 'Paula Mena', sprint: '42' });
  expect(await board.owner.jiraIssue('AC-5')).toMatchObject({ key: 'AC-5' });
  await fails(board.owner.moveJira('AC-5', FORWARD), 'not_found');
  await fails(board.owner.moveJira('AC-1', { transition: '99', from: '1', to: '3' }), 'jira_no_move');
  await fails(board.owner.moveJira('AC-1', { transition: '21', from: '1', to: '9' }), 'jira_no_move');
  const screen = await fails(board.owner.moveJira('AC-1', { transition: '41', from: '1', to: '7' }), 'jira_in_jira');
  expect(screen.details).toEqual({ url: 'https://acme.atlassian.net/browse/AC-1' });
  await fails(board.owner.moveJira('AC-1', { transition: '31', from: '1', to: '9' }), 'jira_in_jira');
  const moved = await fails(board.owner.moveJira('AC-1', BACK), 'jira_moved');
  expect(moved.message).toBe('Alguien la movió a Por hacer hace un momento.');
  // The switch.
  await board.owner.setJiraWrites(false);
  await fails(board.owner.moveJira('AC-1', FORWARD), 'jira_writes_off');
  // A home that is not the open one.
  await board.owner.setJiraWrites(true);
  const closed = await restartWithHome('closed');
  await fails(closed.moveJira('AC-1', FORWARD), 'home_closed');
  expect(posts()).toEqual([]);
  expect(log().map((x) => x.result)).toEqual(['jira_no_move', 'jira_no_move', 'jira_in_jira', 'jira_in_jira', 'jira_moved', 'jira_writes_off']);
});

it('turns the switch off when the home closes, and a restored copy brings nothing to move with', async () => {
  await board.owner.setJiraWrites(true);
  await board.owner.moveJira('AC-1', FORWARD);
  await board.owner.setPassphrase({ passphrase: 'una clave de prueba larga' });
  await board.owner.createBackup();
  const restored = join(board.folder, 'restored');
  await restore(board.copies, restored, { passphrase: 'una clave de prueba larga' });
  expect(readdirSync(restored).filter((name) => name.startsWith('jira'))).toEqual([]);
  const copy = await startServer({ data: restored, port: 0, jira: fake.hosts });
  try {
    await fails(createClient({ url: copy.url, token: board.ownerToken }).moveJira('AC-1', BACK), 'home_arriving');
  } finally {
    await copy.close();
  }

  const closed = await restartWithHome('closed');
  expect((await closed.jira())?.writes).toBe(false);
  const open = await restartWithHome('open');
  expect((await open.jira())?.writes).toBe(false);
  expect(posts()).toHaveLength(1);
});

it('keeps the switch with a new key, and starts it off on connecting and on undo', async () => {
  await board.owner.setJiraWrites(true);
  expect((await board.owner.setJiraToken({ token: FAKE.token })).writes).toBe(true);
  await board.owner.removeJira();
  expect((await board.owner.restoreJira()).writes).toBe(false);
  // Anyone of the owner can turn it off; only the app turns it on.
  const tb = await tbKey();
  await board.owner.setJiraWrites(true);
  expect((await tb.setJiraWrites(false)).writes).toBe(false);
  await fails(tb.setJiraWrites(true), 'jira_app_only');
  await fails(board.agent.setJiraWrites(false), 'owner_only');
});

it('says what Jira answered to the write, reads again, and never tries again', async () => {
  await board.owner.setJiraWrites(true);
  fake.fail.move = { status: 403, times: 1 };
  await fails(board.owner.moveJira('AC-1', FORWARD), 'jira_read_only_key');
  expect((await board.owner.jira())?.error).toBeNull();
  // The key reads and cannot write: the settings say so, until a move goes through.
  expect((await board.owner.jira())?.read_only).toBe(true);
  fake.fail.move = { status: 400, times: 1 };
  await fails(board.owner.moveJira('AC-1', FORWARD), 'jira_no_move');
  fake.fail.move = { status: 409, times: 1 };
  await fails(board.owner.moveJira('AC-1', FORWARD), 'jira_no_move');
  fake.fail.move = { status: 429, retryAfter: '3', times: 1 };
  expect((await fails(board.owner.moveJira('AC-1', FORWARD), 'jira_wait')).details).toEqual({ seconds: 3 });
  fake.fail.move = { status: 500, times: 1 };
  await fails(board.owner.moveJira('AC-1', FORWARD), 'jira_no_move');
  expect(posts()).toHaveLength(5);

  // Sent and cut: Jira, read again, says it moved.
  fake.cutAfterMove = true;
  expect((await board.owner.moveJira('AC-1', FORWARD)).issue).toMatchObject({ status: { id: '3' } });
  expect((await board.owner.jira())?.read_only).toBe(false);
  // And when the reading fails too, nobody knows.
  fake.afterMove = () => (fake.down = true);
  await fails(board.owner.moveJira('AC-1', BACK), 'jira_unsure');
  expect(posts()).toHaveLength(7);
  expect(log().map((x) => x.result)).toEqual(['jira_read_only_key', 'jira_no_move', 'jira_no_move', 'jira_wait', 'jira_no_move', 'moved', 'jira_unsure']);
});

it('moves one at a time, and at most thirty in five minutes', async () => {
  await board.owner.setJiraWrites(true);
  const [first, second] = await Promise.allSettled([board.owner.moveJira('AC-1', FORWARD), board.owner.moveJira('AC-2', FORWARD)]);
  expect([first.status, second.status].sort()).toEqual(['fulfilled', 'rejected']);
  expect((second.status === 'rejected' ? second : first) as PromiseRejectedResult).toMatchObject({ reason: { code: 'jira_wait' } });
  const moved = first.status === 'fulfilled' ? 'AC-1' : 'AC-2';
  for (let i = 1; i < 30; i++) await board.owner.moveJira(moved, i % 2 ? BACK : FORWARD);
  const wait = await fails(board.owner.moveJira(moved, BACK), 'jira_wait');
  expect((wait.details as { seconds: number }).seconds).toBeGreaterThan(200);
  expect(posts()).toHaveLength(30);
});

it('has a single function that writes to Jira, and it only moves', () => {
  const dir = join(import.meta.dirname, '../../../packages/connectors/src');
  const source = readdirSync(dir).map((name) => readFileSync(join(dir, name), 'utf8')).join('\n');
  expect(source.match(/method:\s*'POST'/g)).toHaveLength(1);
  expect(source).not.toMatch(/method:\s*'(PUT|PATCH|DELETE)'/);
  expect(source.match(/\bfetch\(/g)).toHaveLength(2);
  expect(source).toMatch(/`issue\/\$\{key\}\/transitions`, \{\}\), \{\s*method: 'POST'/);
});
