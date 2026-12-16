import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient, type ApiClient } from '@task-board/core';
import { afterEach, describe, expect, it } from 'vitest';
import { fails, server, type TestBoard } from './helpers.ts';

const { initialize, startServer } = server;
const NAME = 'mac-mini.ejemplo.ts.net';

interface Pretend {
  name?: string;
  off?: boolean;
  denied?: boolean;
  https?: boolean;
  web?: Record<string, { Handlers: Record<string, { Proxy: string }> }>;
  funnel?: Record<string, boolean>;
  calls?: string[];
}

interface AddressHome {
  server: TestBoard['server'];
  owner: ApiClient;
  port: number;
  /** What the pretend Tailscale holds now. */
  tailnet(): Pretend;
  set(change: Partial<Pretend>): void;
  /** Cuts the way to its own address, as when Tailscale stops serving it. */
  cut: boolean;
}

const opened: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const one of opened.splice(0)) await one.close();
});

/**
 * A home with a pretend Tailscale. Every `https://<name>.ejemplo.ts.net:<port>` comes back to this same server, as the entry
 * of Tailscale would: the checks have to tell which ones are really its own.
 */
async function addressHome(pretend: Pretend | null): Promise<AddressHome> {
  const folder = mkdtempSync(join(tmpdir(), 'task-board-address-'));
  const data = join(folder, 'data');
  const { code } = initialize(data, 'Mac mini');
  let program = join(folder, 'missing', 'tailscale');
  const state = join(folder, 'ts', 'state.json');
  if (pretend) {
    program = join(folder, 'ts', 'tailscale.mjs');
    mkdirSync(join(folder, 'ts'));
    copyFileSync(join(import.meta.dirname, 'fixtures', 'tailscale.mjs'), program);
    writeFileSync(state, JSON.stringify({ name: NAME, ...pretend }));
  }
  const home = { cut: false } as AddressHome;
  const peerFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname.endsWith('.ejemplo.ts.net')) {
      if (home.cut) throw new TypeError('fetch failed');
      return fetch(`http://127.0.0.1:${url.port}${url.pathname}`, init);
    }
    return fetch(input, init);
  }) as typeof fetch;
  const running = await startServer({ data, port: 0, peerFetch, tailscale: program });
  const { token } = await createClient({ url: running.url }).pair({ code, device_name: 'Prueba' });
  Object.assign(home, {
    server: running,
    owner: createClient({ url: running.url, token }),
    port: Number(new URL(running.url).port),
    tailnet: () => JSON.parse(readFileSync(state, 'utf8')) as Pretend,
    set: (change: Partial<Pretend>) => writeFileSync(state, JSON.stringify({ ...home.tailnet(), ...change })),
  });
  opened.push({ close: async () => (await running.close(), rmSync(folder, { recursive: true, force: true })) });
  await running.home.look();
  return home;
}

const entry = (port: number, target = `http://127.0.0.1:${port}`) => ({ [`${NAME}:${port}`]: { Handlers: { '/': { Proxy: target } } } });
const served = (home: AddressHome) => (home.tailnet().calls ?? []).filter((call) => !call.includes('status'));

describe('the address of a home, found in Tailscale', () => {
  it('31. «Hacerlo visible» creates the entry, finds the address and keeps it', async () => {
    const home = await addressHome({});
    expect((await home.owner.home()).url).toBeNull();
    const found = await home.owner.homeAddress({ serve: true });
    expect(found).toEqual({ url: `https://${NAME}:${home.port}`, visible: true });
    expect(served(home)).toEqual([`serve --bg --yes --https=${home.port} http://127.0.0.1:${home.port}`]);
    expect(await home.owner.home()).toMatchObject({ url: found.url, visible: true });
    // Again: the entry is there, so nothing more is asked of Tailscale.
    await home.owner.homeAddress({ serve: true });
    expect(served(home)).toHaveLength(1);
  });

  it('31. without a session, permission or HTTPS it says why and keeps nothing', async () => {
    for (const [pretend, reason] of [
      [{ off: true }, 'tailscale_off'],
      [{ denied: true }, 'tailscale_denied'],
      [{ https: false }, 'tailscale_https_off'],
      [null, 'tailscale_missing'],
    ] as const) {
      const home = await addressHome(pretend);
      const error = await fails(home.owner.homeAddress({ serve: true }), 'home_address');
      expect(error.details).toMatchObject({ reason });
      if (reason === 'tailscale_https_off') expect(error.details).toMatchObject({ link: 'https://login.tailscale.com/admin/dns' });
      expect(await home.owner.home()).toMatchObject({ url: null, visible: false });
    }
  });

  it('31. after the agent runs the command, a plain search finds it, and so does the home by itself', async () => {
    const home = await addressHome({});
    expect((await fails(home.owner.homeAddress({}), 'home_address')).details).toMatchObject({ reason: 'address_missing' });
    expect(served(home)).toEqual([]);
    home.set({ web: entry(home.port) });
    await home.server.home.look();
    expect(await home.owner.home()).toMatchObject({ url: `https://${NAME}:${home.port}`, visible: true });
  });

  it('31. a port that Tailscale serves for something else is left as it is', async () => {
    const home = await addressHome({});
    home.set({ web: entry(home.port, 'http://127.0.0.1:1') });
    expect((await fails(home.owner.homeAddress({ serve: true }), 'home_address')).details).toMatchObject({ reason: 'address_missing' });
    expect(served(home)).toEqual([]);
    expect(home.tailnet().web).toEqual(entry(home.port, 'http://127.0.0.1:1'));
  });

  it('32. an entry open to the internet with Funnel is not kept', async () => {
    const home = await addressHome({});
    home.set({ web: entry(home.port), funnel: { [`${NAME}:${home.port}`]: true } });
    expect((await fails(home.owner.homeAddress({ serve: true }), 'home_address')).details).toMatchObject({ reason: 'address_public' });
    expect((await fails(home.owner.homeAddress({ url: `https://${NAME}:${home.port}` }), 'home_address')).details).toMatchObject({ reason: 'address_public' });
    expect(served(home)).toEqual([]);
    expect((await home.owner.home()).url).toBeNull();
  });

  it('33. the address of another machine that forwards here is refused by its name', async () => {
    const home = await addressHome({});
    const error = await fails(home.owner.homeAddress({ url: `https://otra.ejemplo.ts.net:${home.port}` }), 'home_address');
    expect(error.details).toMatchObject({ reason: 'address_other_machine' });
    expect(error.message).toBe('Esa dirección es de otra computadora.');
    expect((await home.owner.home()).url).toBeNull();
    // Its own name, by hand, passes the same checks.
    home.set({ web: entry(home.port) });
    expect(await home.owner.homeAddress({ url: `https://${NAME}:${home.port}/` })).toEqual({ url: `https://${NAME}:${home.port}`, visible: true });
  });

  it('by hand without Tailscale only the call to itself counts', async () => {
    const home = await addressHome(null);
    expect(await home.owner.homeAddress({ url: `https://${NAME}:${home.port}` })).toMatchObject({ visible: true });
    home.cut = true;
    expect((await fails(home.owner.homeAddress({ url: `https://${NAME}:${home.port}` }), 'home_address')).details).toMatchObject({ reason: 'address_unreachable' });
  });

  it('calls itself again, so «visible» tells the truth', async () => {
    const home = await addressHome({ web: {} });
    home.set({ web: entry(home.port) });
    await home.server.home.look();
    expect((await home.owner.home()).visible).toBe(true);
    home.cut = true;
    await home.server.home.look();
    expect(await home.owner.home()).toMatchObject({ url: `https://${NAME}:${home.port}`, visible: false });
    home.cut = false;
    await home.server.home.look();
    expect((await home.owner.home()).visible).toBe(true);
  });
});
