import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { basename, join } from 'node:path';
import type { Readable } from 'node:stream';
import { serve } from '@hono/node-server';
import type { JiraHosts } from '@task-board/connectors';
import { BoardError, newId, type CopyInfo } from '@task-board/core';
import { adoptToken, allTokens, listProjects, Store, tokenRow, type Caller } from '@task-board/db';
import { createApp } from './app.ts';
import { Backups, openSingle, type BackupOptions } from './backup.ts';
import { DataFolder, readConfig, saveConfig, savedConfig, SecretsFile, takeLock } from './config.ts';
import { Home } from './home.ts';
import { Tailscale } from './tailscale.ts';
import { Jira } from './jira.ts';
import { findEmbedder, Meaning, type Embedder } from './meaning.ts';

export interface RunningServer {
  url: string;
  readonly store: Store;
  /** The vectors of the open board. Tests wait for them. */
  readonly meaning: Meaning;
  /** Where the board lives. Tests make it look for the other home without waiting 30 seconds. */
  readonly home: Home;
  close(): Promise<void>;
}

/** Listens only on this machine. Tailscale is what makes it reachable from the other ones. */
const HOST = '127.0.0.1';
const UPLOAD_MS = 3_600_000;
const BACKUP_MAX_BYTES = 10e9;
const BACKUP_CHECK_MS = 10 * 60_000;
const UPKEEP_MS = 6 * 3_600_000;
const JIRA_MS = 5 * 60_000;

type Options = {
  data: string;
  port?: number | undefined;
  backup?: Partial<BackupOptions>;
  jira?: JiraHosts;
  /** How this home talks to the other one. Tests cut it at each step. */
  peerFetch?: typeof fetch;
  /** The program of Tailscale to ask. Without it, `TASKBOARD_TAILSCALE` or the usual place of each system. */
  tailscale?: string;
  /** What turns text into vectors. Without it, the optional component of the data folder if it is installed; null turns it off. */
  embedder?: Embedder | null;
};
type Replace = Parameters<typeof createApp>[0]['replace'];

/** Everything that hangs from one open database. The home stays: it belongs to the folder, not to the database. */
function open(folder: DataFolder, options: Options, replace: Replace, home: Home, embedder: Embedder | null) {
  const store = Store.open(folder.database);
  try {
    store.guard = home.guard;
    const config = readConfig(folder);
    const secrets = new SecretsFile(folder);
    const backups = new Backups({ store, folder, secrets, config, home: () => home.block() }, { destination: null, maxBytes: BACKUP_MAX_BYTES, hour: 3, ...options.backup });
    const jira = new Jira(store, folder, options.jira);
    // Moving in Jira belongs to the open home only, and it is turned on again by hand.
    if (!home.isOpen) jira.writesOff();
    const stopping = new AbortController();
    const meaning = new Meaning(store, embedder, stopping.signal);
    const app = createApp({ store, folder, secrets, config, backups, jira, home, meaning, replace, stopped: stopping.signal });
    store.upkeep();
    return { store, config, secrets, backups, jira, meaning, stopping, app };
  } catch (error) {
    store.close();
    throw error;
  }
}

export async function startServer(options: Options): Promise<RunningServer> {
  const folder = new DataFolder(options.data);
  const lock = await takeLock(folder);
  let board: ReturnType<typeof open> | undefined;
  // It belongs to this process, not to one database: a board that arrives makes its own vectors with it.
  const embedder = options.embedder === undefined ? findEmbedder(folder.root) : options.embedder;
  try {
    folder.prepare();
    const replace = (copy: Readable, passphrase: string | undefined, caller: Caller) => replaceBoard(copy, passphrase, caller);
    const home = new Home({ folder, store: () => current.store, linkKey: () => current.secrets.values.link_key, swap: (file) => swapDatabase(file), aside: (passphrase, label) => current.backups.aside(passphrase, folder.aside, label), ...(options.peerFetch && { send: options.peerFetch }), tailscale: new Tailscale(options.tailscale) });
    let current = (board = open(folder, options, replace, home, embedder));
    const stopWrites = home.onChange((block) => block.state === 'open' || current.jira.writesOff());

    /** Closes the board, runs `change` on the files, and opens it again. If opening fails, `back` puts the files as they were. */
    function reopen(change: () => () => void): void {
      current.stopping.abort();
      current.jira.close();
      current.store.close();
      const back = change();
      try {
        board = current = open(folder, options, replace, home, embedder);
      } catch (error) {
        back();
        board = current = open(folder, options, replace, home, embedder);
        throw error;
      }
    }

    /** The final database of the other home, in place of this one. The keys of the devices paired here stay valid. */
    async function swapDatabase(file: string): Promise<void> {
      await current.backups.idle();
      const devices = current.store.read(current.store.system, allTokens);
      const old = join(folder.tmp, newId());
      mkdirSync(old, { mode: 0o700 });
      try {
        reopen(() => {
          const moved: [string, string][] = [];
          for (const end of ['', '-wal', '-shm']) {
            const path = `${folder.database}${end}`;
            if (!existsSync(path)) continue;
            renameSync(path, join(old, basename(path)));
            moved.push([path, join(old, basename(path))]);
          }
          renameSync(file, folder.database);
          return () => {
            rmSync(folder.database, { force: true });
            for (const [path, kept] of moved) renameSync(kept, path);
          };
        });
        const { store } = current;
        store.write(store.system, null, (x) => {
          for (const device of devices) adoptToken(x, device);
        });
      } finally {
        rmSync(old, { recursive: true, force: true });
      }
    }

    async function replaceBoard(copy: Readable, passphrase: string | undefined, caller: Caller): Promise<CopyInfo> {
      // A board that moved away already gave everything to its new home: taking it back writes over what stayed.
      const mustBeEmpty = () => {
        if (home.info().state === 'closed') return;
        if (current.store.read(current.store.system, (x) => listProjects(x, false).length + listProjects(x, true).length)) throw new BoardError('board_not_empty');
      };
      mustBeEmpty();
      const fresh = new DataFolder(join(folder.tmp, newId()));
      const old = join(folder.tmp, newId());
      try {
        const manifest = await openSingle(copy, fresh, passphrase);
        const { created_at } = manifest;
        await current.backups.idle();
        await home.idle();
        mustBeEmpty();
        // From here to the end nothing waits, so no request can find the board half changed.
        const device = current.store.read(current.store.system, (x) => tokenRow(x, caller.tokenId));
        const linked = existsSync(fresh.secrets);
        reopen(() => swap(folder, fresh, old));
        home.arrive({ home: manifest.home, tip: manifest.tip }, linked);
        const { store } = current;
        if (device) store.write(store.system, null, (x) => adoptToken(x, device));
        return { created_at, projects: store.read(store.system, (x) => listProjects(x, false).length) };
      } finally {
        for (const path of [fresh.root, old]) rmSync(path, { recursive: true, force: true });
      }
    }

    const upkeep = setInterval(() => current.store.upkeep(), UPKEEP_MS);
    const server = await new Promise<ReturnType<typeof serve>>((ready, fail) => {
      const starting = serve({ fetch: (request, env) => current.app.fetch(request, env), hostname: HOST, port: options.port ?? current.config.port }, () => ready(starting));
      starting.once('error', fail);
    });
    // A long video over a slow line takes more than the five minutes Node allows.
    if ('requestTimeout' in server) server.requestTimeout = UPLOAD_MS;
    const port = (server.address() as AddressInfo).port;
    lock.listening(port, current.store.instanceId);
    const nightly = setInterval(() => void current.backups.runIfDue(), BACKUP_CHECK_MS);
    void current.backups.runIfDue();
    // Jira is read only by the home that takes changes: a closed one keeps what it read, and nothing more.
    const readJira = () => void (home.isOpen && current.jira.readIfDue());
    const reading = setInterval(readJira, JIRA_MS);
    readJira();
    home.start(port);
    return {
      url: `http://${HOST}:${port}`,
      get store() {
        return current.store;
      },
      get meaning() {
        return current.meaning;
      },
      home,
      async close() {
        clearInterval(upkeep);
        clearInterval(nightly);
        clearInterval(reading);
        stopWrites();
        home.stop();
        current.stopping.abort();
        current.jira.close();
        // Answers in progress get three seconds to finish. Each connection closes as soon as it is free.
        const deadline = Date.now() + 3000;
        const sweep = setInterval(() => {
          if ('closeIdleConnections' in server) Date.now() > deadline ? server.closeAllConnections() : server.closeIdleConnections();
        }, 50);
        await new Promise<void>((done) => server.close(() => done()));
        clearInterval(sweep);
        await current.backups.idle();
        await home.idle();
        current.store.close();
        await embedder?.close();
        lock.release();
      },
    };
  } catch (error) {
    board?.store.close();
    await embedder?.close();
    lock.release();
    throw error;
  }
}

/** Puts the files of a copy in place and returns the way back. The port and the address stay as they are on this machine. */
function swap(folder: DataFolder, fresh: DataFolder, old: string): () => void {
  mkdirSync(old, { mode: 0o700 });
  const before = savedConfig(folder);
  const moved: [from: string, to: string][] = [];
  const move = (from: string, to: string) => {
    if (!existsSync(from)) return;
    renameSync(from, to);
    moved.push([from, to]);
  };
  const back = () => {
    for (const [from, to] of moved.reverse()) {
      rmSync(from, { recursive: true, force: true });
      renameSync(to, from);
    }
    saveConfig(folder, { limits: before.limits, backup: before.backup } as object);
  };
  try {
    const secrets = existsSync(fresh.secrets) ? [folder.secrets] : [];
    for (const file of [folder.database, `${folder.database}-wal`, `${folder.database}-shm`, folder.blobs, folder.backupState, ...secrets]) move(file, join(old, basename(file)));
    for (const file of [fresh.database, fresh.blobs, ...secrets.map(() => fresh.secrets)]) move(file, join(folder.root, basename(file)));
    const { limits, backup } = savedConfig(fresh);
    saveConfig(folder, { ...(limits && { limits }), ...(backup && { backup }) });
    return back;
  } catch (error) {
    back();
    throw error;
  }
}
