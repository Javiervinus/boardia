import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { copyHeaders, createClient, proveHome, ProofError, type ApiClient, type Fingerprint, type HomeState } from '@task-board/core';
import * as db from '@task-board/db';
import * as tar from 'tar-stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HALF_MS } from '../src/home.ts';
import type { RunningServer } from '../src/index.ts';
import { fails, png, server, testBoard, type TestBoard } from './helpers.ts';

const { initialize, startServer } = server;
const passphrase = 'una frase larga de prueba';

/** Lets the clients see that the connections of a stopped server closed, as after a real restart. */
const settle = () => new Promise((done) => setTimeout(done, 100));

/** Every board of a test, closed at its end. */
const opened: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const board of opened.splice(0).reverse()) await board.close().catch(() => {});
});

/** The old home: a board with its address, a passphrase for its copies, and something in it. */
async function oldHome(): Promise<TestBoard & { restart(): Promise<void>; stop(): Promise<void> }> {
  const board = await testBoard();
  let running = true;
  const port = Number(new URL(board.server.url).port);
  const close = board.close.bind(board);
  const home = Object.assign(board, {
    async stop() {
      running = false;
      await board.server.close();
    },
    async restart() {
      if (running) await board.server.close();
      await settle();
      board.server = await startServer({ data: board.data, port, backup: { destination: board.copies } });
      running = true;
    },
    async close() {
      if (!running) {
        rmSync(board.folder, { recursive: true, force: true });
        return;
      }
      await close();
    },
  });
  opened.push(home);
  await board.owner.homeAddress({ url: board.server.url });
  await board.owner.setPassphrase({ passphrase });
  await board.owner.createProject({ key: 'FARO', name: 'Faro', space: 'personal' });
  await board.owner.createTask({ project: 'FARO', title: 'Antes del archivo' });
  await board.agent.upload(png(32, 32, 'antes'), { space: 'personal', name: 'antes.png', alt: 'Prueba' });
  return home;
}

/** `null`: a copy without a passphrase, which carries no secrets. */
const exportFile = async (board: TestBoard, phrase: string | null = passphrase): Promise<Blob> => (await board.owner.singleBackup(phrase ?? undefined)).blob();

/** Each request one home makes to the other passes here first: a test answers some of them itself, or cuts them. */
type Board = { owner: ApiClient; server: RunningServer };

type Hook = (url: string, init: RequestInit) => Promise<Response | null> | Response | null;

interface NewHome {
  data: string;
  server: RunningServer;
  owner: ApiClient;
  token: string;
  hook: Hook | null;
  /** Like killing the process: what is on disk stays. */
  restart(): Promise<void>;
  stop(): Promise<void>;
  close(): Promise<void>;
}

/** A new computer that opens the file. */
async function newHome(file: Blob, phrase: string | null = passphrase): Promise<NewHome> {
  const folder = mkdtempSync(join(tmpdir(), 'task-board-move-'));
  const data = join(folder, 'data');
  const { code } = initialize(data, 'Nuevo');
  let running = true;
  const peerFetch = (async (input: string | URL | Request, init?: RequestInit) => (home.hook && (await home.hook(String(input), init ?? {}))) ?? fetch(input, init)) as typeof fetch;
  const first = await startServer({ data, port: 0, peerFetch });
  const port = Number(new URL(first.url).port);
  const { token } = await createClient({ url: first.url }).pair({ code, device_name: 'Equipo nuevo' });
  const home: NewHome = {
    data,
    server: first,
    owner: createClient({ url: first.url, token }),
    token,
    hook: null,
    async restart() {
      if (running) await home.server.close();
      await settle();
      home.server = await startServer({ data, port, peerFetch });
      running = true;
    },
    async stop() {
      running = false;
      await home.server.close();
    },
    async close() {
      if (running) await home.server.close();
      rmSync(folder, { recursive: true, force: true });
    },
  };
  opened.push(home);
  const answer = await fetch(`${first.url}/api/v1/restore`, { method: 'POST', body: file, headers: { authorization: `Bearer ${token}`, ...copyHeaders(phrase ?? undefined) } });
  expect(answer.status).toBe(200);
  return home;
}

const cut = (pattern: RegExp): Hook => (url) => {
  if (pattern.test(url)) throw new TypeError('cortado');
  return null;
};

/** Never two homes that take changes. */
async function states(...clients: ApiClient[]): Promise<HomeState[]> {
  const found = await Promise.all(clients.map(async (client) => (await client.home()).state));
  expect(found.filter((state) => state === 'open').length).toBeLessThanOrEqual(1);
  return found;
}

/** The same board in both: every table but the keys of the devices, which each home keeps for its own, and the same history. */
async function sameBoard(one: Board, two: Board): Promise<void> {
  const strip = ({ tables, ...rest }: Fingerprint) => ({ ...rest, tables: Object.fromEntries(Object.entries(tables).filter(([name]) => !['tokens', 'actors', 'events'].includes(name))) });
  expect(strip(await two.owner.fingerprint())).toEqual(strip(await one.owner.fingerprint()));
  const history = ({ server: { store } }: Board) => store.read(store.system, (x) => ({ tip: db.tip(x, true), changes: db.changesSince(x, 0).total }));
  expect(history(two)).toEqual(history(one));
}

/** The same plain file with another manifest: what an older or a newer app would have written. */
async function rewrite(file: Blob, change: (manifest: Record<string, any>) => void): Promise<Blob> {
  const entries: { name: string; data: Buffer }[] = [];
  const extract = tar.extract();
  const done = new Promise<void>((resolve, reject) => {
    extract.on('entry', (header, stream, next) => {
      const parts: Buffer[] = [];
      stream.on('data', (part) => parts.push(part as Buffer));
      stream.on('end', () => {
        entries.push({ name: header.name, data: Buffer.concat(parts) });
        next();
      });
    });
    extract.on('finish', resolve);
    extract.on('error', reject);
  });
  extract.end(Buffer.from(await file.arrayBuffer()));
  await done;
  const pack = tar.pack();
  for (const entry of entries) {
    if (entry.name === 'manifest.json') {
      const manifest = JSON.parse(entry.data.toString('utf8')) as Record<string, any>;
      change(manifest);
      entry.data = Buffer.from(JSON.stringify(manifest));
    }
    pack.entry({ name: entry.name, mode: 0o600 }, entry.data);
  }
  pack.finalize();
  const parts: Buffer[] = [];
  for await (const part of pack) parts.push(part as Buffer);
  return new Blob([Buffer.concat(parts)]);
}

const titles = async (client: ApiClient, text: string): Promise<number> => (await client.search(text)).filter((hit) => hit.title === text).length;

describe('a move between two computers', () => {
  it('9. moves with the changes made after the file, and leaves both alike', async () => {
    const a = await oldHome();
    const file = await exportFile(a);
    await a.owner.createTask({ project: 'FARO', title: 'Después del archivo' });
    const photo = await a.agent.upload(png(64, 64, 'después'), { space: 'personal', name: 'despues.png', alt: 'Prueba' });
    const b = await newHome(file);
    const before = (await a.owner.home()).home_id;

    expect(await b.owner.home()).toMatchObject({ state: 'arriving', peer: { home_id: before, url: a.server.url }, problem: null });
    // Nobody writes in the new one before it takes the board.
    await fails(b.owner.createTask({ project: 'FARO', title: 'Muy pronto' }), 'home_arriving');

    const taken = await b.owner.takeOver();
    expect(taken).toMatchObject({ result: 'done', home: { state: 'open', term: 2, searching: false, problem: null } });
    expect(taken.brought).toBeGreaterThan(0);
    const next = (await b.owner.home()).home_id;
    expect(await a.owner.home()).toMatchObject({ state: 'closed', moved_to: { home_id: next, url: null } });
    await sameBoard(a, b);
    expect(await titles(b.owner, 'Después del archivo')).toBe(1);
    const bytes = Buffer.from(await (await createClient({ url: b.server.url, token: a.agentToken }).attachmentContent(photo.id)).arrayBuffer());
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(photo.sha256);

    // The old one takes nothing more, and tells where the board went.
    const refused = await fails(a.agent.createTask({ project: 'FARO', title: 'Tarde' }), 'home_closed');
    expect(refused.details).toMatchObject({ home: { state: 'closed', moved_to: { home_id: next } } });
    expect((await a.owner.me()).home).toMatchObject({ state: 'closed', moved_to: { home_id: next } });
    expect(await (await fetch(`${a.server.url}/healthz`)).json()).toMatchObject({ state: 'closed', term: 1 });

    // Its address, found later, reaches the old one too.
    await b.owner.homeAddress({ url: b.server.url });
    expect((await a.owner.home()).moved_to).toMatchObject({ home_id: next, url: b.server.url });
    // Keys of both computers work in the new one.
    await createClient({ url: b.server.url, token: a.agentToken }).createTask({ project: 'FARO', title: 'Ya en la nueva' });
    expect(await titles(b.owner, 'Ya en la nueva')).toBe(1);
    expect(readdirSync(join(b.data, 'incoming'))).toEqual([]);
  });

  it('10. goes on after a cut at each step, and never has two open', async () => {
    // After 1: the old one never heard.
    const a = await oldHome();
    const b = await newHome(await exportFile(a));
    await b.owner.homeAddress({ url: b.server.url });
    await b.restart();
    expect(await states(a.owner, b.owner)).toEqual(['open', 'arriving']);

    // After 2: the old one froze, and the new one stopped before it took anything.
    b.hook = cut(/\/home\/peer\/(blobs|db)/);
    await fails(b.owner.takeOver(), 'home_unreachable');
    expect(await states(a.owner, b.owner)).toEqual(['moving', 'arriving']);
    const frozen = await fetch(`${a.server.url}/api/v1/tasks`, { method: 'POST', headers: { authorization: `Bearer ${a.agentToken}`, 'content-type': 'application/json', 'idempotency-key': 'nunca' }, body: JSON.stringify({ project: 'FARO', title: 'Nunca' }) });
    expect([frozen.status, frozen.headers.get('retry-after'), (await frozen.json()).error.code]).toEqual([409, '5', 'home_moving']);
    await b.restart();
    // The old one asks: the new one is still taking from it, so it waits.
    await a.server.home.tick();
    expect(await states(a.owner, b.owner)).toEqual(['moving', 'arriving']);

    // Halfway through 3: the database is cut.
    b.hook = cut(/\/home\/peer\/db/);
    await fails(b.owner.takeOver(), 'home_unreachable');
    expect(await states(a.owner, b.owner)).toEqual(['moving', 'arriving']);
    await b.restart();

    // After 4, before 5: open here, and the old one did not hear it.
    b.hook = cut(/\/home\/peer\/done/);
    expect((await b.owner.takeOver()).result).toBe('quiet');
    expect(await states(a.owner, b.owner)).toEqual(['moving', 'open']);
    await b.restart();
    // The old one asks the new one at its address, and closes by itself; the new one, looking for it, finds it closed.
    await a.server.home.tick();
    b.hook = null;
    expect(await states(a.owner, b.owner)).toEqual(['closed', 'open']);
    await b.server.home.tick();
    expect(await b.owner.home()).toMatchObject({ state: 'open', searching: false, problem: null });
    await sameBoard(a, b);
  });

  it('10. after 4, the new one tells the old one itself', async () => {
    const a = await oldHome();
    const b = await newHome(await exportFile(a));
    b.hook = cut(/\/home\/peer\/done/);
    expect((await b.owner.takeOver()).result).toBe('quiet');
    b.hook = null;
    await b.server.home.tick();
    expect(await states(a.owner, b.owner)).toEqual(['closed', 'open']);
    expect(await b.owner.home()).toMatchObject({ searching: false, problem: null });
  });

  it('stops looking for an old home that may not exist, and looks again with the undo', async () => {
    const a = await oldHome();
    const b = await newHome(await exportFile(a));
    await a.stop();
    expect((await b.owner.takeOver()).result).toBe('quiet');
    expect(await b.owner.home()).toMatchObject({ searching: true, problem: 'unreachable' });
    expect(await b.owner.homeSearch({ on: false })).toMatchObject({ state: 'open', searching: false, problem: null });
    await b.server.home.tick();
    expect((await b.owner.home()).problem).toBe(null);
    expect(await b.owner.homeSearch({ on: true })).toMatchObject({ searching: true, problem: 'unreachable' });
  });

  it('going back can wait for the new home, or open knowing what stays there', async () => {
    const a = await oldHome();
    const b = await newHome(await exportFile(a));
    await b.owner.homeAddress({ url: b.server.url });
    expect((await b.owner.takeOver()).result).toBe('done');
    await b.stop();
    await fails(a.owner.takeOver({ wait: true }), 'home_unreachable');
    expect((await a.owner.home()).state).toBe('closed');
    expect(await a.owner.takeOver({ alone: true })).toMatchObject({ result: 'quiet', home: { state: 'open', searching: true, problem: 'unreachable' } });
  });

  it('the move stays halfway when the new one goes quiet, and goes on if it comes back', async () => {
    const a = await oldHome();
    const b = await newHome(await exportFile(a));
    await b.owner.homeAddress({ url: b.server.url });
    b.hook = cut(/\/home\/peer\/db/);
    await fails(b.owner.takeOver(), 'home_unreachable');
    await b.stop();
    await a.server.home.tick();
    expect(await a.owner.home()).toMatchObject({ state: 'moving', problem: null });
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + HALF_MS);
    await a.server.home.tick();
    vi.restoreAllMocks();
    expect(await a.owner.home()).toMatchObject({ state: 'moving', problem: 'unreachable' });
    // It answers again, still taking: no longer halfway.
    await b.restart();
    await a.server.home.tick();
    expect(await a.owner.home()).toMatchObject({ state: 'moving', problem: null });
  });

  it('11. a write during the move waits and is made once', async () => {
    const a = await oldHome();
    const b = await newHome(await exportFile(a));
    b.hook = cut(/\/home\/peer\/db/);
    await fails(b.owner.takeOver(), 'home_unreachable');
    expect((await a.owner.home()).state).toBe('moving');
    // Who takes it, by its name: the devices say where the board is going, and do not follow it yet.
    expect((await a.agent.me()).home.moved_to).toEqual({ home_id: (await b.owner.home()).home_id, term: 2, name: (await b.owner.home()).name, url: null });
    const key = 'escritura-durante-la-mudanza';
    const writing = a.agent.createTask({ project: 'FARO', title: 'Durante' }, key);
    // «Use this one again»: the new one did not come back for what it asked.
    await new Promise((wait) => setTimeout(wait, 300));
    expect(await a.owner.takeOver()).toMatchObject({ result: 'quiet', home: { state: 'open', term: 3 } });
    const task = await writing;
    expect((await a.agent.createTask({ project: 'FARO', title: 'Durante' }, key)).id).toBe(task.id);
    expect(await titles(a.owner, 'Durante')).toBe(1);
    // The new one cannot take it with the term it had.
    b.hook = null;
    expect((await b.owner.takeOver()).result).toBe('stale');
    expect(await states(a.owner, b.owner)).toEqual(['open', 'arriving']);
  }, 20_000);

  it('12. opens alone while the old one is off, and closes it when it comes back', async () => {
    const a = await oldHome();
    const b = await newHome(await exportFile(a));
    await a.stop();
    expect(await b.owner.takeOver()).toMatchObject({ result: 'quiet', home: { state: 'open', term: 2, searching: true, problem: 'unreachable' } });
    await b.owner.createTask({ project: 'FARO', title: 'En la nueva' });
    await b.server.home.tick();
    expect((await b.owner.home()).problem).toBe('unreachable');

    await a.restart();
    expect((await a.owner.home()).state).toBe('open');
    await b.server.home.tick();
    expect(await states(a.owner, b.owner)).toEqual(['closed', 'open']);
    expect(await b.owner.home()).toMatchObject({ searching: false, problem: null });
    expect(await titles(b.owner, 'En la nueva')).toBe(1);
  });

  it('13. brings what the old one wrote while the new one waited', async () => {
    const a = await oldHome();
    const b = await newHome(await exportFile(a));
    await a.stop();
    expect((await b.owner.takeOver()).result).toBe('quiet');
    await a.restart();
    // The old one still takes changes until the new one finds it.
    await a.agent.createTask({ project: 'FARO', title: 'En la vieja, a tiempo' });
    await b.server.home.tick();
    expect(await states(a.owner, b.owner)).toEqual(['closed', 'open']);
    expect(await titles(b.owner, 'En la vieja, a tiempo')).toBe(1);
    await sameBoard(a, b);
  });

  it('14. with changes in both, the old one waits and keeps its own in a file', async () => {
    const a = await oldHome();
    const b = await newHome(await exportFile(a));
    await a.stop();
    await b.owner.takeOver();
    await b.owner.createTask({ project: 'FARO', title: 'Solo en la nueva' });
    await a.restart();
    await a.agent.createTask({ project: 'FARO', title: 'Solo en la vieja' });
    await b.server.home.tick();
    expect(await states(a.owner, b.owner)).toEqual(['conflict', 'open']);
    expect(await b.owner.home()).toMatchObject({ problem: 'diverged', searching: false });
    await fails(a.agent.createTask({ project: 'FARO', title: 'Más' }), 'home_conflict');
    expect(await titles(b.owner, 'Solo en la vieja')).toBe(0);

    // What only the old one has can still leave in a file, and opens in another place with its counts.
    const lost = await exportFile(a);
    const kept = await newHome(lost);
    expect(await titles(kept.owner, 'Solo en la vieja')).toBe(1);
    expect((await kept.owner.home()).state).toBe('arriving');
  });

  it('14. writes again the commits the collector left in the old one', async () => {
    const a = await oldHome();
    const repo = await a.owner.linkRepo('FARO', { machine: 'equipo-de-prueba', path: '/tmp/faro' });
    const b = await newHome(await exportFile(a));
    await a.stop();
    await b.owner.takeOver();
    await b.owner.createTask({ project: 'FARO', title: 'Solo en la nueva' });
    await a.restart();
    await a.agent.sendCommits({ repo_id: repo.id, commits: [{ sha: 'abc1234', title: 'Arregla el faro', at: new Date().toISOString() }] });
    await b.server.home.tick();
    expect(await states(a.owner, b.owner)).toEqual(['closed', 'open']);
    expect(await b.owner.home()).toMatchObject({ problem: null, searching: false });
    const count = async (client: ApiClient) => Object.entries((await client.fingerprint()).tables).find(([name]) => name.includes('commit'))?.[1].rows;
    expect(await count(b.owner)).toBe(await count(a.owner));
  });

  it('15. goes back, with the other one on and with it off', async () => {
    const a = await oldHome();
    const b = await newHome(await exportFile(a));
    await b.owner.takeOver();
    await b.owner.homeAddress({ url: b.server.url });
    await b.owner.createTask({ project: 'FARO', title: 'Hecha en la nueva' });

    // On: the old one takes the final board of the new one, and the new one closes.
    expect(await a.owner.takeOver()).toMatchObject({ result: 'done', home: { state: 'open', term: 3 } });
    expect(await states(a.owner, b.owner)).toEqual(['open', 'closed']);
    expect(await titles(a.owner, 'Hecha en la nueva')).toBe(1);
    await sameBoard(a, b);

    // Off: it opens with what it has, and brings the rest when the other one comes back.
    expect(await b.owner.takeOver()).toMatchObject({ result: 'done', home: { term: 4 } });
    await b.owner.createTask({ project: 'FARO', title: 'Otra vez en la nueva' });
    await b.stop();
    expect(await a.owner.takeOver()).toMatchObject({ result: 'quiet', home: { state: 'open', term: 5, searching: true } });
    expect(await titles(a.owner, 'Otra vez en la nueva')).toBe(0);
    await b.restart();
    await a.server.home.tick();
    expect(await states(a.owner, b.owner)).toEqual(['open', 'closed']);
    expect(await titles(a.owner, 'Otra vez en la nueva')).toBe(1);
  });

  it('16. the same file in two computers: the second one does not open', async () => {
    const a = await oldHome();
    const file = await exportFile(a);
    const b = await newHome(file);
    const c = await newHome(file);
    expect((await b.owner.takeOver()).result).toBe('done');
    expect(await c.owner.takeOver()).toMatchObject({ result: 'stale', home: { state: 'arriving', problem: 'stale' } });
    expect(await states(a.owner, b.owner, c.owner)).toEqual(['closed', 'open', 'arriving']);
  });

  it('16. with the old one off, both open, and the late one closes or waits', async () => {
    const a = await oldHome();
    const file = await exportFile(a);
    const [b, c, d] = [await newHome(file), await newHome(file), await newHome(file)];
    await a.stop();
    for (const home of [b, c, d]) expect((await home.owner.takeOver()).result).toBe('quiet');
    await d.owner.createTask({ project: 'FARO', title: 'Solo en d' });
    await a.restart();
    for (const home of [b, c, d]) await home.server.home.tick();
    expect((await a.owner.home()).moved_to?.home_id).toBe((await b.owner.home()).home_id);
    expect((await c.owner.home()).state).toBe('closed');
    expect(await d.owner.home()).toMatchObject({ state: 'conflict', problem: 'diverged' });
    expect(await states(a.owner, b.owner, c.owner, d.owner)).toEqual(['closed', 'open', 'closed', 'conflict']);
  });

  it('17. a file from before another move does not open', async () => {
    const a = await oldHome();
    const first = await exportFile(a);
    const b = await newHome(await exportFile(a));
    await b.owner.takeOver();
    const late = await newHome(first);
    const b_id = (await b.owner.home()).home_id;
    expect(await late.owner.takeOver()).toMatchObject({ result: 'stale', home: { state: 'arriving' }, there: { home_id: b_id } });
    // Nor after the board came back to the first computer.
    await b.owner.homeAddress({ url: b.server.url });
    expect((await a.owner.takeOver()).result).toBe('done');
    const later = await newHome(first);
    expect(await later.owner.takeOver()).toMatchObject({ result: 'stale', home: { state: 'arriving' }, there: { home_id: (await a.owner.home()).home_id, url: a.server.url } });
    expect(await states(a.owner, b.owner, late.owner, later.owner)).toEqual(['open', 'closed', 'arriving', 'arriving']);
  });

  it('18. a copy without the passphrase cannot close the old one, and says so', async () => {
    const a = await oldHome();
    const b = await newHome(await exportFile(a, null), null);
    expect((await b.owner.home()).problem).toBe('no_link');
    expect(await b.owner.takeOver()).toMatchObject({ result: 'no_link', home: { state: 'open', searching: false, problem: 'no_link' } });
    expect((await a.owner.home()).state).toBe('open');
    await a.agent.createTask({ project: 'FARO', title: 'La vieja sigue' });
  });

  it('19. a cut attachment goes on from where it stopped', async () => {
    const a = await oldHome();
    const file = await exportFile(a);
    const big = await a.agent.upload(png(16, 16, 'x'.repeat(3 * 1024 * 1024)), { space: 'personal', name: 'grande.png', alt: 'Prueba' });
    const b = await newHome(file);
    const ranges: (string | null)[] = [];
    const half = 1024 * 1024;
    b.hook = async (url, init) => {
      if (!url.includes(`/blobs/${big.sha256}`)) return null;
      const range = new Headers(init.headers).get('range');
      ranges.push(range);
      if (range) return null;
      const whole = new Uint8Array(await (await fetch(url, init)).arrayBuffer());
      let sent = false;
      const body = new ReadableStream({
        async pull(controller) {
          // The line goes down a moment after the first part arrived.
          if (sent) return void setTimeout(() => controller.error(new Error('cortado')), 200);
          sent = true;
          controller.enqueue(whole.slice(0, half));
        },
      });
      return new Response(body, { status: 200 });
    };
    await fails(b.owner.takeOver(), 'home_unreachable');
    expect(await states(a.owner, b.owner)).toEqual(['moving', 'arriving']);
    expect((await b.owner.takeOver()).result).toBe('done');
    expect(ranges).toEqual([null, `bytes=${half}-`]);
    const bytes = Buffer.from(await (await createClient({ url: b.server.url, token: a.agentToken }).attachmentContent(big.id)).arrayBuffer());
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(big.sha256);
    expect(existsSync(join(b.data, 'incoming', `${big.sha256}.part`))).toBe(false);
  });
  it('20. a copy from an older app opens without a home to close, and one from a newer app is refused', async () => {
    const a = await oldHome();
    const plain = await exportFile(a, null);
    const older = await newHome(await rewrite(plain, (manifest) => {
      delete manifest.home;
      delete manifest.tip;
    }), null);
    expect(await older.owner.home()).toMatchObject({ state: 'arriving', peer: null, problem: null });
    expect(await older.owner.takeOver()).toMatchObject({ result: 'quiet', home: { state: 'open', term: 2, searching: false, problem: null } });

    const folder = mkdtempSync(join(tmpdir(), 'task-board-move-'));
    const { code } = initialize(join(folder, 'data'), 'Nuevo');
    const fresh = await startServer({ data: join(folder, 'data'), port: 0 });
    opened.push({ close: async () => (await fresh.close(), rmSync(folder, { recursive: true, force: true })) });
    const { token } = await createClient({ url: fresh.url }).pair({ code, device_name: 'Equipo nuevo' });
    const newer = await rewrite(plain, (manifest) => (manifest.fingerprint.schema_version += 1));
    const answer = await fetch(`${fresh.url}/api/v1/restore`, { method: 'POST', body: newer, headers: { authorization: `Bearer ${token}`, ...copyHeaders() } });
    expect((await answer.json()).error.code).toBe('backup_newer');
    expect(await createClient({ url: fresh.url, token }).home()).toMatchObject({ state: 'open', term: 1, peer: null });
  });
});

describe('devices and safety', () => {
  it('21. a server that copies the answers of the real one does not pass the proof', async () => {
    const a = await oldHome();
    const { instance_id } = await a.owner.me();
    const real = await proveHome(a.server.url, a.ownerToken, { instance_id, term: 1 });
    expect(real).toMatchObject({ state: 'open', term: 1, url: a.server.url });
    // Another address that passes every request to the real one: its answers name the real address.
    const relay = ((_url: string | URL | Request, init?: RequestInit) => fetch(`${a.server.url}/api/v1/home/proof`, init)) as typeof fetch;
    await expect(proveHome('https://falso.example', a.ownerToken, { instance_id, term: 1 }, relay)).rejects.toThrow(new ProofError('url'));
    // An unknown key gets no answer, and a wrong one gets no proof.
    await expect(proveHome(a.server.url, 'tb_no_existe', { instance_id, term: 1 })).rejects.toThrow(ProofError);
    const answer = await fetch(`${a.server.url}/api/v1/home/proof`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://otro.example' }, body: JSON.stringify({ who: 'a'.repeat(64), nonce: 'b'.repeat(64) }) });
    expect(answer.status).toBe(401);
    // A device that saw a newer term does not go back to an older one.
    await expect(proveHome(a.server.url, a.ownerToken, { instance_id, term: 2 })).rejects.toThrow(new ProofError('term'));
  });

  it('22. a made up address moves nothing', async () => {
    const a = await oldHome();
    await a.agent.homeSeen({ url: 'http://127.0.0.1:9' });
    expect(await a.owner.home()).toMatchObject({ state: 'open', term: 1, problem: null });
    // An address that does not reach this same server is not kept.
    const other = await testBoard();
    opened.push(other);
    await fails(a.owner.homeAddress({ url: other.server.url }), 'home_address');
    expect((await a.owner.home()).url).toBe(a.server.url);
    // Without the key of the board, nothing between homes is answered.
    const hello = await fetch(`${a.server.url}/api/v1/home/peer/freeze`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `TB-Move x.${Math.floor(Date.now() / 1000)}.${'0'.repeat(64)}` }, body: '{}' });
    expect(hello.status).toBe(401);
    expect((await a.owner.home()).state).toBe('open');
  });

  it('22. a hint toward another board moves no device', async () => {
    const a = await oldHome();
    const other = await testBoard();
    opened.push(other);
    const { instance_id } = await a.owner.me();
    // The own home lies: it says the board went to another server, which does not know this key.
    const sent: string[] = [];
    const liar = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).startsWith(other.server.url)) sent.push(`${JSON.stringify(init?.headers ?? {})} ${String(init?.body ?? '')}`);
      if (String(input).endsWith('/api/v1/tasks') && init?.method === 'POST')
        return Response.json({ error: { code: 'home_closed', message: 'Se mudó', details: { home: { home_id: 'x', name: 'x', term: 1, state: 'closed', url: null, moved_to: { home_id: 'y', name: 'Otra', term: 9, url: other.server.url } } } } }, { status: 409 });
      return fetch(input, init);
    }) as typeof fetch;
    const failed: string[] = [];
    const moved: string[] = [];
    const device = createClient({ url: a.server.url, token: a.agentToken, fetch: liar, follow: { known: { instance_id, term: 1 }, moved: (to) => void moved.push(to.url), failed: (_url, error) => void failed.push(error.message) } });
    await fails(device.createTask({ project: 'FARO', title: 'No sale' }), 'home_closed');
    expect([moved, failed, device.url()]).toEqual([[], ['status 401'], a.server.url]);
    // The other server was asked for its proof, and never got the key.
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.join('\n')).not.toContain(a.agentToken);
    // A device that just failed waits before it tries again.
    await fails(device.createTask({ project: 'FARO', title: 'No sale' }), 'home_closed');
    expect(failed).toHaveLength(1);
  });

  it('23. a device does not go down to an older term', async () => {
    const a = await oldHome();
    const b = await newHome(await exportFile(a));
    await b.owner.homeAddress({ url: b.server.url });
    await b.owner.takeOver();
    const { instance_id } = await b.owner.me();
    const moved: string[] = [];
    const device = createClient({ url: a.server.url, token: a.agentToken, follow: { known: { instance_id, term: 5 }, moved: (to) => void moved.push(to.url) } });
    await fails(device.createTask({ project: 'FARO', title: 'No baja' }), 'home_closed');
    await expect(device.moveTo(b.server.url)).rejects.toThrow(new ProofError('term'));
    expect([moved, device.url(), device.place().term]).toEqual([[], a.server.url, 5]);
  });

  it('24. devices follow the board by themselves: one that reads, one that writes, and one in the middle of a write', async () => {
    const a = await oldHome();
    const b = await newHome(await exportFile(a));
    const learned: number[] = [];
    const moves: { url: string; previous_url: string; term: number }[] = [];
    const follow = { moved: (to: { url: string; previous_url: string; term: number }) => void moves.push({ url: to.url, previous_url: to.previous_url, term: to.term }) };
    // Like `tb`: it knows only its address and key, and learns the board from its own home.
    const reader = createClient({ url: a.server.url, token: a.agentToken, follow: { ...follow, ask: true, learned: (place) => void learned.push(place.term) } });
    expect(await reader.projects()).toBeTruthy();
    expect(reader.place()).toMatchObject({ instance_id: (await a.owner.me()).instance_id, term: 1 });
    const writer = createClient({ url: a.server.url, token: a.ownerToken, follow: { ...follow, known: reader.place() } });
    const late = createClient({ url: a.server.url, token: a.agentToken, follow: { ...follow, known: reader.place() } });

    // The new one has no address yet: devices read what stayed, and wait.
    await b.owner.takeOver();
    await fails(writer.createTask({ project: 'FARO', title: 'Sin dirección' }), 'home_closed');
    expect(writer.url()).toBe(a.server.url);

    await b.owner.homeAddress({ url: b.server.url });
    const fresh = createClient({ url: a.server.url, token: a.agentToken, follow: { ...follow, ask: true } });
    expect((await fresh.tasks({ project: 'FARO' })).length).toBeGreaterThan(0);
    expect(fresh.url()).toBe(b.server.url);
    const task = await writer.createTask({ project: 'FARO', title: 'En la nueva' }, 'seguir-una-vez');
    expect(writer.url()).toBe(b.server.url);
    expect((await writer.createTask({ project: 'FARO', title: 'En la nueva' }, 'seguir-una-vez')).id).toBe(task.id);
    expect(await titles(b.owner, 'En la nueva')).toBe(1);
    expect((await late.me()).home).toMatchObject({ state: 'open', term: 2 });
    expect(late.url()).toBe(b.server.url);
    expect(moves).toEqual(Array(3).fill({ url: b.server.url, previous_url: a.server.url, term: 2 }));
    expect(learned).toEqual([1]);
  });

  it('11. a device that writes during the move ends in the new home, once', async () => {
    const a = await oldHome();
    const b = await newHome(await exportFile(a));
    await b.owner.homeAddress({ url: b.server.url });
    const { instance_id } = await a.owner.me();
    const device = createClient({ url: a.server.url, token: a.agentToken, follow: { known: { instance_id, term: 1 }, moved: () => {} } });
    b.hook = cut(/\/home\/peer\/db/);
    await fails(b.owner.takeOver(), 'home_unreachable');
    const writing = device.createTask({ project: 'FARO', title: 'Mientras se muda' }, 'durante-y-despues');
    await new Promise((wait) => setTimeout(wait, 300));
    b.hook = null;
    expect((await b.owner.takeOver()).result).toBe('done');
    const task = await writing;
    expect(device.url()).toBe(b.server.url);
    expect(await titles(b.owner, 'Mientras se muda')).toBe(1);
    expect((await b.owner.task(task.id)).task.title).toBe('Mientras se muda');
  }, 20_000);

  it('25. after the move Jira and the copies wait in the new one, and the old one does neither', async () => {
    const a = await oldHome();
    const b = await newHome(await exportFile(a));
    await b.owner.takeOver();
    expect(await b.owner.jira()).toBeNull();
    expect(await b.owner.backupState()).toMatchObject({ configured: false, passphrase: true });
    await fails(a.owner.createBackup(), 'home_closed');
    await fails(a.owner.readJira(), 'home_closed');
    await fails(a.owner.connectJira({ site: 'https://ejemplo.atlassian.net', email: 'prueba@ejemplo.com', token: 'falso' } as never), 'home_closed');
  });

  it('26. a home with a newer term in the place of the copies stops the copies of the other one', async () => {
    const a = await oldHome();
    await a.owner.createBackup();
    const b = await newHome(await exportFile(a));
    await a.stop();
    await b.owner.takeOver();
    // The newer one takes the place of the old one.
    await b.owner.setBackupPlace(a.copies);
    await b.owner.createBackup();
    await a.restart();
    await fails(a.owner.createBackup(), 'backup_other_home');
    expect((await a.owner.backupState()).error).toBeTruthy();
  });
});

describe('round 5, the rest', () => {
  it('27. a commit in the old one and changes in the new one: no question, the commit is here once and the old one closes', async () => {
    const a = await oldHome();
    const repo = await a.owner.linkRepo('FARO', { machine: 'equipo-de-prueba', path: '/tmp/faro' });
    const b = await newHome(await exportFile(a));
    await a.stop();
    await b.owner.takeOver();
    await b.owner.createTask({ project: 'FARO', title: 'Solo en la nueva' });
    await a.restart();
    const commits = { repo_id: repo.id, commits: [{ sha: 'abc1234', title: 'Arregla el faro', at: new Date().toISOString() }] };
    await a.agent.sendCommits(commits);
    await b.server.home.tick();
    expect(await states(a.owner, b.owner)).toEqual(['closed', 'open']);
    expect(await b.owner.home()).toMatchObject({ problem: null, brought: { name: (await a.owner.home()).name, total: 1, commits: 1 } });
    const count = async () => Object.entries((await b.owner.fingerprint()).tables).find(([name]) => name.includes('commit'))?.[1].rows;
    const before = await count();
    // The collector sends it again on its next pass, now to the new one.
    expect((await createClient({ url: b.server.url, token: a.agentToken }).sendCommits(commits)).added).toBe(0);
    expect(await count()).toBe(before);
  });

  it('28. a comment of an agent in the old one: the new one stays open and the old one waits in conflict', async () => {
    const a = await oldHome();
    const b = await newHome(await exportFile(a));
    await a.stop();
    await b.owner.takeOver();
    const task = await b.owner.createTask({ project: 'FARO', title: 'Solo en la nueva' });
    await a.restart();
    const there = await a.agent.createTask({ project: 'FARO', title: 'Con un comentario' });
    await a.agent.addComment({ target_type: 'task', target: there.id, body: 'Lo revisé' });
    await b.server.home.tick();
    expect(await states(a.owner, b.owner)).toEqual(['conflict', 'open']);
    expect(await b.owner.home()).toMatchObject({ problem: 'diverged' });
    const seen = await b.owner.homeChanges();
    expect(seen.here).toMatchObject({ state: 'open', by: { person: 1 } });
    expect(seen.here.items[0]).toMatchObject({ who: 'person', task: task.key, title: 'Solo en la nueva' });
    expect(seen.there).toMatchObject({ state: 'conflict', home_id: (await a.owner.home()).home_id, repeatable: 0, by: { agent: 2, person: 0, collector: 0 } });
    expect(seen.there!.items.map((item) => item.entity_type)).toEqual(['comment', 'task']);
    expect(seen.there!.items[0]).toMatchObject({ who: 'agent', actor: { name: 'Robot' }, task: there.key, title: 'Con un comentario' });
  });

  it('29. who tells apart the owner, an agent and the collector that uses the key of the owner', async () => {
    const a = await oldHome();
    const repo = await a.owner.linkRepo('FARO', { machine: 'equipo-de-prueba', path: '/tmp/faro' });
    const b = await newHome(await exportFile(a));
    await a.stop();
    await b.owner.takeOver();
    await a.restart();
    await a.owner.createTask({ project: 'FARO', title: 'Del dueño' });
    await a.agent.createTask({ project: 'FARO', title: 'Del agente' });
    await a.owner.sendCommits({ repo_id: repo.id, commits: [{ sha: 'def5678', title: 'Del recolector', at: new Date().toISOString() }] });
    const seen = await b.owner.homeChanges();
    expect(seen.there_error).toBeNull();
    expect(seen.here).toMatchObject({ total: 0, items: [] });
    expect(seen.there).toMatchObject({ total: 3, repeatable: 1, by: { person: 1, agent: 1, collector: 1, integration: 0 }, more: false });
    expect(seen.there!.items.map((item) => item.who)).toEqual(['collector', 'agent', 'person']);
    expect(seen.common).toEqual((await b.owner.home()).peer?.common);
    // When the other one does not answer, the screen still has what this one knows.
    await a.stop();
    expect(await b.owner.homeChanges()).toMatchObject({ there: null, there_error: 'unreachable', here: { total: 0 } });
    await fails(createClient({ url: b.server.url, token: a.agentToken }).homeChanges(), 'owner_only');
  });

  it('31. keeping the new board: the old one gives its commits, keeps its own in a closed file and closes', async () => {
    const a = await oldHome();
    const repo = await a.owner.linkRepo('FARO', { machine: 'equipo-de-prueba', path: '/tmp/faro' });
    const b = await newHome(await exportFile(a));
    await a.stop();
    await b.owner.takeOver();
    await b.owner.createTask({ project: 'FARO', title: 'Solo en la nueva' });
    await a.restart();
    await a.agent.createTask({ project: 'FARO', title: 'Solo en la vieja' });
    await a.agent.sendCommits({ repo_id: repo.id, commits: [{ sha: 'abc1234', title: 'Arregla el faro', at: new Date().toISOString() }] });
    await b.server.home.tick();
    expect(await states(a.owner, b.owner)).toEqual(['conflict', 'open']);
    await fails(b.owner.homeChoose({ keep: 'here', passphrase: 'otra frase que no es' }), 'backup_wrong_passphrase');
    const chosen = await b.owner.homeChoose({ keep: 'here', passphrase });
    expect(chosen.home).toMatchObject({ state: 'open', problem: null, searching: false });
    expect(chosen.where).toBe((await a.owner.home()).name);
    expect(await states(a.owner, b.owner)).toEqual(['closed', 'open']);
    expect((await a.owner.home()).moved_to).toMatchObject({ home_id: chosen.home.home_id });
    expect(await titles(b.owner, 'Solo en la vieja')).toBe(0);
    const count = async (client: ApiClient) => Object.entries((await client.fingerprint()).tables).find(([name]) => name.includes('commit'))?.[1].rows;
    expect(await count(b.owner)).toBe(await count(a.owner));
    await fails(b.owner.homeChoose({ keep: 'there', passphrase }), 'home_chosen');
    const files = readdirSync(join(a.data, 'aside'));
    expect(files).toEqual([chosen.file]);
    // The file opens like any copy, with the passphrase, and has what only the old one had.
    const kept = await newHome(new Blob([readFileSync(join(a.data, 'aside', chosen.file))]));
    expect(await titles(kept.owner, 'Solo en la vieja')).toBe(1);
    expect(await titles(kept.owner, 'Solo en la nueva')).toBe(0);
  });

  it('32. using the old board: the new one keeps its own in a closed file and takes the other one, and the old one closes', async () => {
    const a = await oldHome();
    const b = await newHome(await exportFile(a));
    await a.stop();
    await b.owner.takeOver();
    await b.owner.createTask({ project: 'FARO', title: 'Solo en la nueva' });
    await a.restart();
    await a.owner.createTask({ project: 'FARO', title: 'Solo en la vieja' });
    await b.server.home.tick();
    expect(await states(a.owner, b.owner)).toEqual(['conflict', 'open']);
    const chosen = await b.owner.homeChoose({ keep: 'there', passphrase });
    expect(chosen.home).toMatchObject({ state: 'open', problem: null });
    expect(chosen.where).toBe(chosen.home.name);
    expect(await states(a.owner, b.owner)).toEqual(['closed', 'open']);
    expect(await titles(b.owner, 'Solo en la vieja')).toBe(1);
    expect(await titles(b.owner, 'Solo en la nueva')).toBe(0);
    // The devices paired here still write here.
    expect((await b.owner.createTask({ project: 'FARO', title: 'Después' })).title).toBe('Después');
    const kept = await newHome(new Blob([readFileSync(join(b.data, 'aside', chosen.file))]));
    expect(await titles(kept.owner, 'Solo en la nueva')).toBe(1);
  });

  it('33. the new one knows who already arrived: the keys that proved themselves there after it opened', async () => {
    const a = await oldHome();
    const b = await newHome(await exportFile(a));
    await b.owner.homeAddress({ url: b.server.url });
    expect(await b.owner.home()).toMatchObject({ since: null, arrived: [] });
    await b.owner.takeOver();
    const opened = await b.owner.home();
    expect(opened.since).not.toBeNull();
    expect(opened.arrived).toEqual([]);
    const { instance_id, term } = await b.owner.me().then((me) => ({ instance_id: me.instance_id, term: me.home.term }));
    const device = createClient({ url: a.server.url, token: a.agentToken, follow: { known: { instance_id, term }, moved: () => {} } });
    await device.moveTo(b.server.url);
    const agent = (await b.owner.tokens()).find((x) => x.kind === 'agent' && !x.revoked_at)!;
    expect((await b.owner.home()).arrived).toEqual([agent.id]);
    // Asking again does not write again.
    await device.moveTo(b.server.url);
    expect((await b.owner.home()).arrived).toEqual([agent.id]);
  });

  it('30. the new one moves without an address: the old one says so, and learns it when the new one finds it', async () => {
    const a = await oldHome();
    const b = await newHome(await exportFile(a));
    await b.owner.takeOver();
    expect(await states(a.owner, b.owner)).toEqual(['closed', 'open']);
    const before = await a.owner.home();
    const there = await b.owner.home();
    expect(before.moved_to).toMatchObject({ home_id: there.home_id, name: there.name, url: null });
    const device = createClient({ url: a.server.url, token: a.agentToken, follow: { ask: true, moved: () => {} } });
    await fails(device.createTask({ project: 'FARO', title: 'Sin dirección' }), 'home_closed');
    await b.owner.homeAddress({ url: b.server.url });
    expect((await a.owner.home()).moved_to).toMatchObject({ url: b.server.url, term: 2 });
    expect((await device.createTask({ project: 'FARO', title: 'Con dirección' })).title).toBe('Con dirección');
    expect(device.url()).toBe(b.server.url);
  });
});
