import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BoardError, UPLOAD_LIMITS, type BackupWeeks, type UploadLimits } from '@task-board/core';
import { WEB_FOLDER } from './web.ts';

/** Everything of one board lives in this folder, with no absolute paths inside, so the folder can move. */
export class DataFolder {
  readonly root: string;
  constructor(root: string) {
    this.root = root;
  }
  get database(): string {
    return join(this.root, 'board.db');
  }
  get blobs(): string {
    return join(this.root, 'blobs');
  }
  get tmp(): string {
    return join(this.root, 'tmp');
  }
  get config(): string {
    return join(this.root, 'config.json');
  }
  get secrets(): string {
    return join(this.root, 'secrets.json');
  }
  get backupState(): string {
    return join(this.root, 'backup-state.json');
  }
  /** The key of Jira and what was read with it. Both stay out of the database and of every copy. */
  get jiraKey(): string {
    return join(this.root, 'jira.json');
  }
  get jiraTasks(): string {
    return join(this.root, 'jira-tasks.json');
  }
  /** What was moved in Jira from here, and what failed. Outside the database and every copy. */
  get jiraLog(): string {
    return join(this.root, 'jira-log.json');
  }
  /** Which computer has the board that takes changes. Never in a copy. */
  get home(): string {
    return join(this.root, 'home.json');
  }
  /** The boards the owner did not choose, when two homes changed apart: each one whole, in a closed file. */
  get aside(): string {
    return join(this.root, 'aside');
  }
  get lock(): string {
    return join(this.root, 'server.lock');
  }
  blob(sha256: string): string {
    return join(this.blobs, sha256.slice(0, 2), sha256);
  }
  prepare(): void {
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    rmSync(this.tmp, { recursive: true, force: true });
    for (const folder of [this.blobs, this.tmp]) mkdirSync(folder, { recursive: true, mode: 0o700 });
  }
}

export interface ServerConfig {
  port: number;
  /** Extra origins that may call the API, besides the server's own and the desktop app. */
  origins: string[];
  limits: UploadLimits;
  /** Folder of the built web app. */
  web: string;
  /**
   * Where the copies go, when it was chosen in the settings, and the places chosen before.
   * A restored board is paused: the original may still be writing in the same place.
   */
  backup: { to?: string; places?: string[]; paused?: boolean; off?: boolean; hour?: number; weeks?: BackupWeeks; maxGb?: number; kept?: boolean };
}

export const DEFAULT_PORT = 4630;

export const savedConfig = (folder: DataFolder): Partial<ServerConfig> => (existsSync(folder.config) ? (JSON.parse(readFileSync(folder.config, 'utf8')) as Partial<ServerConfig>) : {});

export function readConfig(folder: DataFolder): ServerConfig {
  const saved = savedConfig(folder);
  return { port: saved.port ?? DEFAULT_PORT, origins: saved.origins ?? [], limits: { ...UPLOAD_LIMITS, ...saved.limits }, web: process.env.TASKBOARD_WEB ?? saved.web ?? WEB_FOLDER, backup: saved.backup ?? {} };
}

/** Writes only what was changed, so the rest of the file keeps following the defaults. */
export const saveConfig = (folder: DataFolder, patch: Partial<ServerConfig>): void => replaceJson(folder.config, { ...savedConfig(folder), ...patch });

/** The configuration that came in a copy, with the copies paused until somebody chooses a place here. */
export function saveRestored(folder: DataFolder, { backup, ...config }: Partial<ServerConfig>): void {
  const { to, places = [], ...rest } = backup ?? {};
  replaceJson(folder.config, { ...config, backup: { ...rest, paused: true, places: [...new Set([to ?? [], places].flat())] } });
}

export function replaceJson(file: string, value: unknown): void {
  writeFileSync(`${file}.new`, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(`${file}.new`, file);
}

/** Kept out of the database, in a file that only the server user can read. */
export interface Secrets {
  link_key: string;
  /** Public half of the key of the daily copies. It closes them and cannot open them. */
  backup_recipient?: string;
  /** The other half, closed with the passphrase of the owner, which is not stored. */
  backup_key?: string;
}

export class SecretsFile {
  readonly #file: string;
  #values: Secrets;

  constructor(folder: DataFolder) {
    this.#file = folder.secrets;
    if (existsSync(this.#file)) {
      chmodSync(this.#file, 0o600);
      this.#values = JSON.parse(readFileSync(this.#file, 'utf8')) as Secrets;
    } else {
      this.#values = { link_key: randomBytes(32).toString('base64url') };
      this.set({});
    }
  }
  get values(): Readonly<Secrets> {
    return this.#values;
  }
  set(values: Partial<Secrets>): void {
    this.#values = { ...this.#values, ...values };
    replaceJson(this.#file, this.#values);
  }
}

const held = new Set<string>();

/** What a lock says: who holds it and, once the server listens, where to ask it. */
type Holder = { pid: number; port?: number; instance?: string; at?: number };
const STARTING_MS = 10 * 60_000;

/**
 * One server per data folder. A lock left by a process that died does not count, nor one whose server
 * does not answer as this board: after a restart of the machine its number can belong to another program.
 */
export async function takeLock(folder: DataFolder): Promise<{ release(): void; listening(port: number, instance: string): void }> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(folder.lock, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: 'wx' });
      held.add(folder.lock);
      return {
        release() {
          held.delete(folder.lock);
          rmSync(folder.lock, { force: true });
        },
        listening(port, instance) {
          replaceJson(folder.lock, { pid: process.pid, port, instance });
        },
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (held.has(folder.lock) || (await isRunning(readHolder(folder)))) break;
      rmSync(folder.lock, { force: true });
    }
  }
  throw new BoardError('server_running');
}

function readHolder(folder: DataFolder): Holder {
  try {
    // An older server wrote only the number.
    const holder = JSON.parse(readFileSync(folder.lock, 'utf8')) as Holder | number;
    return typeof holder === 'number' ? { pid: holder } : holder;
  } catch {
    return { pid: 0 };
  }
}

async function isRunning({ pid, port, instance, at }: Holder): Promise<boolean> {
  if (!pid || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EPERM') return false;
  }
  if (port && instance) {
    const answer = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(3000) })
      .then((response) => response.json() as Promise<{ instance_id?: string }>)
      .catch(() => null);
    return answer?.instance_id === instance;
  }
  // A command that works on the folder without listening, or a server still starting: they take seconds.
  return at === undefined || Date.now() - at < STARTING_MS;
}
