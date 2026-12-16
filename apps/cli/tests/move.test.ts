import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { testBoard, type TestBoard } from '../../server/tests/helpers.ts';

const MAIN = fileURLToPath(new URL('../src/main.ts', import.meta.url));
let a: TestBoard;
let b: TestBoard;
let config: string;

function run(args: string[], env: Record<string, string> = {}): Promise<{ code: number | null; out: string; err: string }> {
  const { CLAUDE_CODE_SESSION_ID: _, ...base } = process.env;
  const child = spawn(process.execPath, [MAIN, ...args], { cwd: a.folder, env: { ...base, TASKBOARD_CONFIG: config, TASKBOARD_URL: '', TASKBOARD_TOKEN: '', TASKBOARD_PROFILE: '', TASKBOARD_SESSION: '', ...env } });
  const result = { code: null as number | null, out: '', err: '' };
  child.stdout.on('data', (chunk) => (result.out += chunk));
  child.stderr.on('data', (chunk) => (result.err += chunk));
  child.stdin.end();
  return new Promise((done) => child.on('close', (code) => done({ ...result, code })));
}
const profiles = () => (JSON.parse(readFileSync(config, 'utf8')) as { profiles: Record<string, { url: string; term?: number; previous_url?: string }> }).profiles;

beforeAll(async () => {
  [a, b] = await Promise.all([testBoard(), testBoard()]);
  config = join(a.folder, 'cli', 'config.json');
  await a.owner.homeAddress({ url: a.server.url });
  await a.owner.createProject({ key: 'FARO', name: 'Faro', space: 'personal' });
  await a.owner.createTask({ project: 'FARO', title: 'Antes de mudarse' });
  const { code } = await a.owner.pairingCode();
  expect((await run(['device', 'pair', a.server.url, code])).code).toBe(0);
  expect((await run(['key', 'create', 'Agente', '--save', 'agente'])).code).toBe(0);
});
afterAll(async () => {
  await a.close();
  await b.close();
});

it('moves the board with tb, and every profile follows it by itself', async () => {
  const phrase = join(a.folder, 'frase.txt');
  writeFileSync(phrase, 'una frase larga de prueba\n', { mode: 0o600 });
  const file = join(a.folder, 'tablero.tbk');
  expect(await run(['--profile', 'owner', 'move', 'export', file])).toMatchObject({ code: 2, err: expect.stringContaining('--passphrase-file') });
  expect(await run(['--profile', 'owner', 'backup', 'passphrase', phrase])).toMatchObject({ code: 0 });
  expect(await run(['--profile', 'owner', 'move', 'export', file, '--passphrase-file', phrase])).toMatchObject({ code: 0, out: expect.stringContaining('move open') });
  // The agent learns the board from its own home, before the move.
  expect(await run(['task', 'list', '--project', 'FARO'])).toMatchObject({ code: 0, err: '' });
  expect(profiles().agente).toMatchObject({ url: a.server.url, term: 1 });

  // The new computer: its owner opens the file with the key of that server.
  const there = { TASKBOARD_URL: b.server.url, TASKBOARD_TOKEN: b.ownerToken };
  const opened = await run(['move', 'open', file, '--passphrase-file', phrase, '--json'], there);
  expect(opened, opened.err).toMatchObject({ code: 0 });
  expect(JSON.parse(opened.out)).toMatchObject({ copy: { projects: 1 }, result: 'done', home: { state: 'open', term: 2 } });
  expect(await run(['home', 'address', b.server.url], there)).toMatchObject({ code: 0, out: expect.stringContaining(b.server.url) });
  expect(await run(['--profile', 'owner', 'move', 'status'])).toMatchObject({ code: 0 });

  // The old one says where the board went: the agent follows, keeps the new address and writes there.
  const listed = await run(['task', 'list', '--project', 'FARO']);
  expect(listed).toMatchObject({ code: 0, err: expect.stringContaining(`se mudó a ${b.server.url}`), out: expect.stringContaining('Antes de mudarse') });
  expect(profiles().agente).toMatchObject({ url: b.server.url, term: 2, previous_url: a.server.url });
  expect(await run(['task', 'add', 'Ya en la nueva', '--project', 'FARO'])).toMatchObject({ code: 0, err: '' });
  expect((await b.owner.tasks({ project: 'FARO' })).map((task) => task.title)).toContain('Ya en la nueva');
  // An address in the environment that the board left still works for that profile.
  expect(await run(['task', 'list', '--project', 'FARO'], { TASKBOARD_URL: a.server.url })).toMatchObject({ code: 0 });
  expect(await run(['--profile', 'owner', 'move', 'status', '--json'])).toMatchObject({ code: 0, out: expect.stringContaining('"state": "open"') });
  expect(profiles().owner).toMatchObject({ url: b.server.url });
});

it('moves a device by hand only to an address that proves the board', async () => {
  const other = await testBoard();
  try {
    expect(await run(['device', 'move', other.server.url])).toMatchObject({ code: 2, err: expect.stringContaining('no probó') });
    expect(profiles().agente).toMatchObject({ url: b.server.url });
    expect(await run(['device', 'move', b.server.url, '--json'])).toMatchObject({ code: 0 });
  } finally {
    await other.close();
  }
});

it('takes the board back to the computer it left, and the profiles come back with it', async () => {
  const phrase = join(a.folder, 'frase.txt');
  const file = join(a.folder, 'vuelta.tbk');
  expect(await run(['--profile', 'owner', 'move', 'export', file, '--passphrase-file', phrase])).toMatchObject({ code: 0 });
  expect(await run(['task', 'add', 'Después del archivo', '--project', 'FARO'])).toMatchObject({ code: 0 });

  // A board that is still open never gets a copy over what it has.
  const open = await run(['move', 'open', file, '--passphrase-file', phrase], { TASKBOARD_URL: b.server.url, TASKBOARD_TOKEN: b.ownerToken });
  expect(open).toMatchObject({ code: 5, err: expect.stringContaining('ya tiene proyectos') });

  // The old computer is closed and points to the new one, and still it is where the file opens.
  // The owner names the address it left, and its own key goes there.
  const opened = await run(['--profile', 'owner', 'move', 'open', file, '--passphrase-file', phrase, '--json'], { TASKBOARD_URL: a.server.url });
  expect(opened, opened.err).toMatchObject({ code: 0 });
  expect(JSON.parse(opened.out)).toMatchObject({ result: 'done', brought: 1, home: { state: 'open', term: 3 } });
  expect((await a.owner.tasks({ project: 'FARO' })).map((task) => task.title)).toContain('Después del archivo');

  const listed = await run(['task', 'list', '--project', 'FARO']);
  expect(listed).toMatchObject({ code: 0, err: expect.stringContaining(`se mudó a ${a.server.url}`) });
  expect(profiles().agente).toMatchObject({ url: a.server.url, term: 3 });
  expect(await run(['--profile', 'owner', 'move', 'status'])).toMatchObject({ code: 0, out: expect.stringContaining('vive aquí') });
  expect(profiles().owner).toMatchObject({ url: a.server.url, term: 3 });
});
