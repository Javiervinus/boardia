import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createClient, type ApiClient } from '@task-board/core';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { adf, FAKE, fakeJira, THUMB_BYTES, type FakeIssue } from '../../../packages/connectors/tests/fake-jira.ts';
import { fails, server, testBoard, type TestBoard } from './helpers.ts';

const { startServer } = server;

let fake: Awaited<ReturnType<typeof fakeJira>>;
let board: TestBoard;
const SPRINT = { id: 42, name: 'Sprint 42', state: 'active', boardId: 7 };
const PICTURE = Buffer.from('una imagen de prueba');

const task = (more: Partial<FakeIssue> = {}): FakeIssue => ({
  key: 'AC-1',
  title: 'Tarea secreta de la empresa',
  statusId: '1',
  status: 'Por hacer',
  sprints: [SPRINT],
  description: adf('Descripción privada'),
  files: [
    { id: '10001', filename: 'captura.png', mimeType: 'image/png', content: PICTURE },
    { id: '10002', filename: 'informe.pdf', mimeType: 'application/pdf', content: Buffer.from('%PDF de prueba') },
    { id: '10003', filename: 'enorme.png', mimeType: 'image/png', size: 30_000_000 },
  ],
  comments: Array.from({ length: 31 }, (_, i) => ({ id: String(500 + i), author: 'Ana', body: adf(`Comentario privado ${i + 1}`) })),
  transitions: [
    { id: '21', to: { id: '3', name: 'En curso', state: 'indeterminate' } },
    { id: '11', to: { id: '1', name: 'Por hacer', state: 'new' } },
  ],
  ...more,
});

beforeEach(async () => {
  fake = await fakeJira([task(), { key: 'AC-9', title: 'De otra persona', other: true, files: [{ id: '20001', filename: 'ajena.png', mimeType: 'image/png', content: PICTURE }] }]);
  fake.boards[7] = [['1'], ['3']];
  board = await testBoard(fake.hosts);
  await board.owner.connectJira(FAKE);
});
afterEach(async () => {
  await board.close();
  await fake.close();
});

const holding = (folder: string, text: string | Buffer): string[] =>
  readdirSync(folder, { recursive: true, withFileTypes: true }).filter((x) => x.isFile() && readFileSync(join(x.parentPath, x.name)).includes(text)).map((x) => x.name);
const download = (path: string, headers: Record<string, string> = {}) => fetch(`${board.server.url}${path}`, { headers });
const links = (...items: { id: string; mode: 'view' | 'thumb' | 'save' }[]) => board.owner.jiraFileLinks({ key: 'AC-1', items });
const code = async (response: Response) => ((await response.json()) as { error: { code: string } }).error.code;

it('opens a task of the list as it is in Jira, and keeps nothing of it', async () => {
  const view = await board.owner.jiraIssue('AC-1');
  expect(view).toMatchObject({ key: 'AC-1', title: 'Tarea secreta de la empresa', status: { id: '1', category: 'todo' }, description: [{ type: 'paragraph', content: [{ text: 'Descripción privada' }] }] });
  // The columns of its board, kept with the list, put the targets in order.
  expect(view.targets.map((x) => x.transition)).toEqual(['11', '21']);
  expect(view.comments).toMatchObject({ total: 31, next: 30, comments: { length: 30 } });
  expect(await board.owner.jiraComments('AC-1', 30)).toMatchObject({ next: null, comments: [{ id: '500' }] });

  for (const text of ['Descripción privada', 'Comentario privado', 'captura.png']) expect(holding(board.data, text)).toEqual([]);
  expect(fake.requests.every((x) => x.startsWith('GET '))).toBe(true);
});

it('only opens the tasks of the list, and only for the owner', async () => {
  for (const key of ['AC-9', 'AC-404', 'ac-1']) await fails(board.owner.jiraIssue(key), 'not_found');
  await fails(board.owner.jiraComments('AC-9', 0), 'not_found');
  await fails(board.owner.jiraFileLinks({ key: 'AC-9', items: [{ id: '20001', mode: 'view' }] }), 'not_found');
  const { agent } = board;
  for (const call of [() => agent.jiraIssue('AC-1'), () => agent.jiraComments('AC-1', 0), () => agent.jiraFileLinks({ key: 'AC-1', items: [{ id: '10001', mode: 'view' }] })]) await fails(call(), 'owner_only');
  expect(fake.requests.some((x) => x.includes('AC-9'))).toBe(false);
});

it('passes the files of the task through for five minutes, without keeping them', async () => {
  const [view, thumb, save] = await links({ id: '10001', mode: 'view' }, { id: '10001', mode: 'thumb' }, { id: '10002', mode: 'save' });
  expect(Date.parse(view!.expires_at) - Date.now()).toBeLessThanOrEqual(5 * 60_000);
  expect(view!.path).toMatch(/^\/jira-files\/[\w-]{32}$/);

  const shown = await download(view!.path);
  expect(shown.status).toBe(200);
  expect(Object.fromEntries(['content-type', 'cache-control', 'x-content-type-options', 'content-security-policy'].map((name) => [name, shown.headers.get(name)]))).toEqual({
    'content-type': 'image/png',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'content-security-policy': "sandbox; default-src 'none'",
  });
  expect(Buffer.from(await shown.arrayBuffer())).toEqual(PICTURE);
  const part = await download(view!.path, { range: 'bytes=4-9' });
  expect([part.status, part.headers.get('content-range'), await part.text()]).toEqual([206, 'bytes 4-9/20', 'imagen']);
  expect(Buffer.from(await (await download(thumb!.path)).arrayBuffer())).toEqual(THUMB_BYTES);
  const saved = await download(save!.path);
  expect([saved.headers.get('content-type'), saved.headers.get('content-disposition'), await saved.text()]).toEqual(['application/octet-stream', "attachment; filename*=UTF-8''informe.pdf", '%PDF de prueba']);

  expect(holding(board.data, PICTURE)).toEqual([]);
  expect(fake.requests.filter((x) => x.includes('/attachment/')).every((x) => x.includes('redirect=false'))).toBe(true);
});

it('gives no address for a file of another task, a file that is not a picture, or one too big to see', async () => {
  await fails(links({ id: '20001', mode: 'view' }), 'not_found');
  await fails(links({ id: '10002', mode: 'view' }), 'not_found');
  await fails(links({ id: '10002', mode: 'thumb' }), 'not_found');
  await fails(links({ id: '10003', mode: 'view' }), 'too_large');
  // The small version of a big picture is small.
  expect(await links({ id: '10003', mode: 'thumb' })).toHaveLength(1);
});

it('ends the address when it is wrong, when Jira is removed and when Jira sends elsewhere', async () => {
  expect(await code(await download('/jira-files/no-es-un-enlace'))).toBe('link_invalid');
  const [view] = await links({ id: '10001', mode: 'view' });
  fake.redirectFiles = true;
  expect(await code(await download(view!.path))).toBe('jira_down');
  fake.redirectFiles = false;
  await board.owner.removeJira();
  expect(await code(await download(view!.path))).toBe('link_invalid');
});

it('stops a file that weighs more than the limit, whether Jira says it or not', async () => {
  await board.owner.setLimits({ image: 1_000_000 });
  fake.issues[0]!.files!.push({ id: '10004', filename: 'mentira.png', mimeType: 'image/png', size: 10, content: Buffer.alloc(1_500_000, 1) });
  const [view] = await links({ id: '10004', mode: 'view' });
  const said = await download(view!.path);
  expect([said.status, await code(said)]).toEqual([413, 'too_large']);
  fake.noLength = true;
  const unsaid = await download(view!.path);
  const got = await unsaid.arrayBuffer().then((bytes) => bytes.byteLength, () => -1);
  expect(got).toBeLessThanOrEqual(1_000_000);
});

it('finds tasks of Jira by their words for the app of the owner, only reading', async () => {
  expect(await board.owner.findJira('tarea secreta')).toEqual([
    { key: 'AC-1', title: 'Tarea secreta de la empresa', url: 'https://acme.atlassian.net/browse/AC-1', status: 'Por hacer', category: 'todo', type: { kind: expect.any(String), name: expect.any(String) } },
  ]);
  // Someone else's task too: the search is for what the board does not have.
  expect((await board.owner.findJira('otra persona')).map((x) => x.key)).toEqual(['AC-9']);
  expect(await board.owner.findJira('"')).toEqual([]);
  await fails(board.agent.findJira('tarea'), 'owner_only');
  // What is not of the list is shown and forgotten.
  expect(holding(board.data, 'De otra persona')).toEqual([]);
  expect(fake.requests.every((x) => x.startsWith('GET '))).toBe(true);
  fake.down = true;
  await fails(board.owner.findJira('tarea'), 'jira_down');
});

it('says how long Jira asks to wait', async () => {
  fake.fail.issue = { status: 429, retryAfter: '30' };
  const error = await fails(board.owner.jiraIssue('AC-1'), 'jira_wait');
  expect(error.details).toEqual({ seconds: 30 });
  expect(error.message).toBe('Jira pide esperar 30 segundos.');
});

it('reads nothing of Jira while this home is not the open one', async () => {
  const [view] = await links({ id: '10001', mode: 'view' });
  await board.server.close();
  const file = join(board.data, 'home.json');
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), state: 'closed' }));
  board.server = await startServer({ data: board.data, port: 0, backup: { destination: board.copies }, jira: fake.hosts });
  const owner: ApiClient = createClient({ url: board.server.url, token: board.ownerToken });
  const before = fake.requests.length;
  expect(await owner.jira()).toMatchObject({ site: 'acme' });
  await fails(owner.jiraIssue('AC-1'), 'home_closed');
  await fails(owner.jiraComments('AC-1', 0), 'home_closed');
  await fails(owner.jiraFileLinks({ key: 'AC-1', items: [{ id: '10001', mode: 'view' }] }), 'home_closed');
  await fails(owner.findJira('tarea'), 'home_closed');
  expect(await code(await download(view!.path))).toBe('home_closed');
  expect(fake.requests.length).toBe(before);
});
