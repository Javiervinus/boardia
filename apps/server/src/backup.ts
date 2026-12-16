import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { APP_VERSION, BoardError, newId, t, type BackupPlace, type BackupResult, type BackupState, type BackupVerification, type CopyInfo, type Fingerprint, type HistoryPoint, type HomeBlock, type Input, type SingleState } from '@task-board/core';
import { inspectCopy, SCHEMA_VERSION, storage, type Store } from '@task-board/db';
import { Decrypter, Encrypter, generateX25519Identity, identityToRecipient } from 'age-encryption';
import * as tar from 'tar-stream';
import { arrivingHome, type CopyOrigin } from './home.ts';
import { DataFolder, saveConfig, saveRestored, type SecretsFile, type ServerConfig } from './config.ts';
import { isInside, openDestination, placeName, readAddress, type Destination, type Transfer } from './destinations.ts';
import { freeAt, otherDisks } from './disks.ts';

/**
 * Two forms. `single` is one file with everything, closed with a passphrase, for moving house.
 * `daily` sends the data of each day and every attachment only once:
 *
 *   board.json            which board these copies belong to
 *   key.age               the key that opens them, closed with the passphrase
 *   daily/<time>.tbk.age  data and secrets
 *   daily/<time>.json     the attachments that copy needs: only hashes, the names of the files below
 *   blobs/<hash>.age
 *
 * The server keeps the public half of the key. It can make copies and it cannot open them:
 * the passphrase is not stored anywhere on this machine.
 */
interface Manifest {
  format: 1;
  form: 'daily' | 'single';
  app_version: string;
  created_at: string;
  fingerprint: Fingerprint;
  blobs: BlobRef[];
  /** Where it was made and its last change. Copies from before the move between computers do not have them. */
  home?: { home_id: string; name: string; term: number; url: string | null };
  tip?: HistoryPoint;
}

/** What the destination of the daily copies says about whose they are. Older marks have only the first two. */
interface Mark {
  instance_id: string;
  recipient: string;
  home_id?: string;
  term?: number;
  url?: string | null;
  at?: string;
}

interface BlobRef {
  sha256: string;
  size: number;
}

interface CopyIndex {
  format: 1;
  size: number;
  blobs: BlobRef[];
}

const SHA = /^[0-9a-f]{64}$/;
const KEEP_DAYS = 7;
const DEFAULT_WEEKS = 6;
/** The settings show whole weeks before the last seven days, and those touch the two newest weeks of the calendar. */
const NEWEST_WEEKS = 2;
const BATCH_FILES = 100;
const BATCH_BYTES = 16 * 1024 * 1024;
const TRY_SECONDS = 8;
const HOUR = 3_600_000;

type Key = { passphrase: string } | { recipient: string } | null;
interface OpenKeys {
  passphrase?: string | undefined;
  identity?: string | undefined;
}

async function encrypted(source: Readable, key: Key): Promise<Readable> {
  if (!key) return source;
  const encrypter = new Encrypter();
  if ('passphrase' in key) encrypter.setPassphrase(key.passphrase);
  else encrypter.addRecipient(key.recipient);
  return Readable.fromWeb((await encrypter.encrypt(Readable.toWeb(source) as ReadableStream<Uint8Array>)) as never);
}

/** Looks at the start of a stream without using it up. */
async function peek(source: Readable, size: number): Promise<[string, Readable]> {
  const parts = source.iterator({ destroyOnReturn: false });
  const head: Buffer[] = [];
  for (let have = 0; have < size; ) {
    const { done, value } = (await parts.next()) as IteratorResult<Buffer, undefined>;
    if (done) break;
    head.push(value);
    have += value.length;
  }
  const whole = Readable.from((async function* () {
    yield* head;
    yield* parts;
  })(), { objectMode: false });
  return [Buffer.concat(head).toString('latin1', 0, size), whole.once('close', () => source.destroy())];
}

/** Whether all of a closed copy went in before it failed: then it was cut, not damaged in the middle. */
type Reading = { ended: boolean };

async function decrypted(input: Readable, keys: OpenKeys, reading?: Reading): Promise<Readable> {
  const [head, source] = await peek(input, 60);
  if (!head.startsWith('age-encryption.org')) return source;
  if (head.includes('-> X25519') && !keys.identity) throw new BoardError('backup_part');
  if (!keys.passphrase && !keys.identity) throw new BoardError('backup_passphrase');
  const decrypter = new Decrypter();
  if (keys.passphrase) decrypter.addPassphrase(keys.passphrase);
  if (keys.identity) decrypter.addIdentity(keys.identity);
  try {
    // Pulled one part at a time, so nothing is read ahead of what is being opened.
    const parts = sealed(source, reading);
    const pulled = new ReadableStream<Uint8Array>({ pull: async (into) => void (await parts.next().then(({ done, value }) => (done ? into.close() : into.enqueue(value)))) }, { highWaterMark: 0 });
    return Readable.fromWeb((await decrypter.decrypt(pulled)) as never);
  } catch {
    throw new BoardError('backup_wrong_passphrase');
  }
}

/** The sealed parts of an age file: 64 KiB and their tag, after the header and the nonce. */
const SEALED = 64 * 1024 + 16;

/**
 * Hands a closed copy over one sealed part at a time, and marks when the last one goes. Each part is opened when the
 * next one comes, and the last one when nothing else comes: failing after the last one left means the file ends too
 * soon. A part damaged in the last few hundred KiB, already on its way when the last one leaves, looks the same.
 */
async function* sealed(source: Readable, reading?: Reading): AsyncGenerator<Uint8Array> {
  let held = Buffer.alloc(0);
  let start = -1;
  for await (const part of source) {
    held = Buffer.concat([held, part as Buffer]);
    if (start < 0) {
      const line = held.indexOf('\n--- ');
      const end = line < 0 ? -1 : held.indexOf('\n', line + 1);
      if (end < 0 || held.length < end + 1 + 16) continue;
      start = end + 1 + 16;
      yield held.subarray(0, start);
      held = held.subarray(start);
    }
    while (held.length > SEALED) {
      yield held.subarray(0, SEALED);
      held = held.subarray(SEALED);
    }
  }
  if (reading) reading.ended = true;
  yield held;
}

/** A copy that ends too soon was cut on its way; a full disk here is not a damaged copy. */
function whyItFailed(error: Error & { code?: string }, reading: Reading): BoardError {
  if (error.code === 'ENOSPC' || error.code === 'EDQUOT') return new BoardError('restore_no_space');
  if (/unexpected end of data/i.test(error.message) || (reading.ended && /invalid tag|final chunk/i.test(error.message))) return new BoardError('backup_cut');
  return new BoardError('backup_damaged', { what: error.message });
}

async function closeKey(identity: string, passphrase: string): Promise<string> {
  const encrypter = new Encrypter();
  encrypter.setPassphrase(passphrase);
  return Buffer.from(await encrypter.encrypt(identity)).toString('base64');
}

async function openKey(closed: Uint8Array, passphrase: string | undefined): Promise<string> {
  if (!passphrase) throw new BoardError('backup_passphrase');
  const decrypter = new Decrypter();
  decrypter.addPassphrase(passphrase);
  return decrypter.decrypt(closed, 'text').catch(() => {
    throw new BoardError('backup_wrong_passphrase');
  });
}

export interface BackupOptions {
  /** See `openDestination`. Null turns the daily copies off. */
  destination: string | null;
  /** How the settings call that place. */
  name?: string | undefined;
  sshConfig?: string | undefined;
  /** The copies never take more than this in the destination. */
  maxBytes: number;
  /** Hour of the day, in the time of this machine. */
  hour: number;
}

export interface Single {
  source: Readable;
  name: string;
  size: number;
  state: SingleState;
  stop(): Promise<void>;
}

export class Backups {
  readonly #store: Store;
  readonly #folder: DataFolder;
  readonly #secrets: SecretsFile;
  readonly #options: BackupOptions;
  readonly #config: ServerConfig;
  readonly #home: () => HomeBlock | null;
  #address: string | null;
  #running: BackupState['running'] = null;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(parts: { store: Store; folder: DataFolder; secrets: SecretsFile; config: ServerConfig; home?: () => HomeBlock }, options: BackupOptions) {
    if (options.destination && isInside(options.destination, parts.folder.root)) throw new BoardError('backup_inside');
    this.#store = parts.store;
    this.#folder = parts.folder;
    this.#secrets = parts.secrets;
    this.#options = options;
    this.#config = parts.config;
    this.#home = parts.home ?? (() => null);
    const { to, paused } = parts.config.backup;
    this.#address = paused ? null : (to ?? options.destination);
  }

  /** The one given when starting the server, and the ones chosen in the settings. */
  #places(): BackupPlace[] {
    const { destination, name } = this.#options;
    return [...new Set([destination, ...(this.#config.backup.places ?? []), this.#address])].flatMap((address) => (address ? { address, name: (address === destination && name) || placeName(address), on: address === this.#address } : []));
  }

  state(): BackupState {
    const saved = existsSync(this.#folder.backupState) ? (JSON.parse(readFileSync(this.#folder.backupState, 'utf8')) as Partial<BackupState>) : {};
    return { last_ok_at: null, last_try_at: null, error: null, bytes: 0, copies: [], ...saved, ...this.#settings(), running: this.#running, places: this.#places() };
  }

  #settings() {
    const { off, kept = false, hour = this.#options.hour, weeks = DEFAULT_WEEKS, maxGb } = this.#config.backup;
    const passphrase = Boolean(this.#secrets.values.backup_recipient);
    const size = statSync(this.#folder.database).size + this.#store.read(this.#store.system, (x) => storage(x).bytes);
    return { on: passphrase && !off, configured: Boolean(this.#address), passphrase, kept, hour, weeks, size, max_bytes: maxGb ? maxGb * 1e9 : this.#options.maxBytes };
  }

  #save(patch: ServerConfig['backup']): void {
    this.#config.backup = { ...this.#config.backup, ...patch };
    saveConfig(this.#folder, { backup: this.#config.backup });
  }

  /** Turning them off leaves every copy where it is. */
  set({ on, max_gb, ...rest }: Input<'patchBackups'>): BackupState {
    if (on && !this.#secrets.values.backup_recipient) throw new BoardError('backup_passphrase');
    this.#save({ ...rest, ...(on !== undefined && { off: !on }), ...(max_gb && { maxGb: max_gb }) });
    if (on) void this.runIfDue();
    return this.state();
  }

  disks = async () => ({ disks: await otherDisks(this.#folder.root), free: this.#address && !this.#address.startsWith('sftp://') ? await freeAt(this.#address) : null });

  #remember(values: Partial<BackupState>): void {
    const { last_ok_at, last_try_at, error, bytes, copies } = { ...this.state(), ...values };
    writeFileSync(this.#folder.backupState, `${JSON.stringify({ last_ok_at, last_try_at, error, bytes, copies }, null, 2)}\n`);
  }

  /** One at a time: two copies at once could remove what the other is using. */
  #alone<T>(work: (scratch: string) => Promise<T>): Promise<T> {
    const next = this.#queue.then(async () => {
      const scratch = join(this.#folder.tmp, newId());
      await mkdir(scratch, { mode: 0o700 });
      try {
        return await work(scratch);
      } finally {
        await rm(scratch, { recursive: true, force: true });
      }
    });
    this.#queue = next.catch(() => {});
    return next;
  }

  /** Waits for the copy in progress, so closing the server does not leave it halfway. */
  idle = (): Promise<unknown> => this.#queue;

  /** The key never changes, so a new passphrase also opens the copies already made. */
  async setPassphrase(passphrase: string, current: string | undefined): Promise<void> {
    const closed = this.#secrets.values.backup_key;
    const identity = closed ? await openKey(Buffer.from(closed, 'base64'), current) : await generateX25519Identity();
    const recipient = await identityToRecipient(identity);
    this.#secrets.set({ backup_recipient: recipient, backup_key: await closeKey(identity, passphrase) });
    if (this.#config.backup.kept) this.#save({ kept: false });
    // The copies that are already there open with the new one from now on, and at the latest after the next copy.
    if (closed && this.#address) void this.#alone(async (scratch) => {
      const destination = this.#target();
      if ((await destination.list()).has('board.json') && this.#isMine(await read(destination, 'board.json', scratch), recipient)) await destination.put([await small(scratch, 'key.age', Buffer.from(this.#secrets.values.backup_key!, 'base64'))]);
    }).catch(() => {});
  }

  async checkPassphrase(passphrase: string): Promise<void> {
    const closed = this.#secrets.values.backup_key;
    if (!closed) throw new BoardError('backup_passphrase');
    await openKey(Buffer.from(closed, 'base64'), passphrase);
  }

  #mark(recipient: string): string {
    const home = this.#home();
    return JSON.stringify({ instance_id: this.#store.instanceId, recipient, ...(home && { home_id: home.home_id, term: home.term, url: home.url, at: new Date().toISOString() }) } satisfies Mark);
  }

  /**
   * The copies of this board, made by this home or by one it took over. A home with the same term or a newer one copies
   * there now: this one is old, and does not copy over it.
   */
  #isMine(content: Buffer, recipient?: string): boolean {
    let mark: Mark;
    try {
      mark = JSON.parse(content.toString()) as Mark;
    } catch {
      throw new BoardError('backup_damaged', { what: 'board.json' });
    }
    if (mark.instance_id !== this.#store.instanceId) throw new BoardError('backup_other_board');
    const home = this.#home();
    if (home && mark.home_id && mark.home_id !== home.home_id && (mark.term ?? 1) >= home.term) throw new BoardError('backup_other_home', { name: mark.url ? new URL(mark.url).hostname : '' });
    return recipient === undefined || mark.recipient === recipient;
  }

  /** Tries the place before it takes the copies. What the other place has stays there. */
  async setPlace(text: string): Promise<BackupState> {
    const address = readAddress(text);
    if (isInside(address, this.#folder.root)) throw new BoardError('backup_inside');
    return this.#alone(async (scratch) => {
      const destination = openDestination(address, { ...this.#options, seconds: TRY_SECONDS });
      const files = await destination.list();
      if (files.has('board.json')) this.#isMine(await read(destination, 'board.json', scratch));
      await destination.put([await small(scratch, 'place.txt', '')]);
      await destination.remove(['place.txt']);
      const places = [...new Set([...this.#places().map((place) => place.address), address])].filter((place) => place !== this.#options.destination);
      this.#save({ to: address, places, paused: false });
      this.#address = address;
      const copies = completeCopies(files).map(madeAt);
      this.#remember({ copies, last_ok_at: copies.at(-1) ?? null, last_try_at: null, error: null, bytes: sum(files) });
      return this.state();
    });
  }

  /** Runs a daily copy when the last one is from before the chosen hour. After a failure it waits an hour. */
  async runIfDue(now = new Date()): Promise<void> {
    const state = this.state();
    // A home that moved, or that is moving, does not copy: the copies are of the one that takes changes.
    if (this.#home() && this.#home()!.state !== 'open') return;
    if (!state.configured || !state.on || state.running) return;
    const due = new Date(now);
    due.setHours(state.hour, 0, 0, 0);
    if (due > now) due.setDate(due.getDate() - 1);
    if (state.last_ok_at && Date.parse(state.last_ok_at) >= due.getTime()) return;
    if (state.error && state.last_try_at && now.getTime() - Date.parse(state.last_try_at) < HOUR) return;
    await this.daily().catch((error: unknown) => console.error(error instanceof BoardError ? error.message : error));
  }

  daily(): Promise<BackupResult> {
    this.#running ??= { done: 0, total: 0 };
    return this.#alone(async (scratch) => {
      const started = new Date().toISOString();
      this.#running = { done: 0, total: 0 };
      try {
        const { copies, ...result } = await this.#daily(scratch);
        this.#remember({ last_ok_at: started, last_try_at: started, error: null, bytes: result.total_bytes, copies });
        return result;
      } catch (error) {
        this.#remember({ last_try_at: started, error: error instanceof BoardError ? error.message : String(error) });
        throw error;
      } finally {
        this.#running = null;
      }
    });
  }

  async #daily(scratch: string): Promise<BackupResult & { copies: string[] }> {
    const destination = this.#target();
    const { backup_recipient: recipient, backup_key: key } = this.#secrets.values;
    if (!recipient || !key) throw new BoardError('backup_passphrase');
    const home = this.#home();
    if (home && home.state !== 'open') throw new BoardError(`home_${home.state as 'closed'}`, { name: home.moved_to?.name ?? '' });
    const stored = await destination.list();

    const { copies, max_bytes: maxBytes } = this.state();
    // With its disk away, the folder looks empty, and a copy there would fill the disk of the board.
    if (copies.length && !stored.has('board.json')) throw new BoardError('backup_gone');
    const mark = this.#mark(recipient);
    if (stored.has('board.json') && !this.#isMine(await read(destination, 'board.json', scratch), recipient)) throw new BoardError('backup_other_board');

    const { manifest, file, size } = await this.#pack('daily', scratch, { recipient });
    const name = `daily/${stamp(manifest)}`;
    const fresh = manifest.blobs.filter((blob) => !stored.has(blobName(blob.sha256)));
    const expected = new Map([...stored, [`${name}.tbk.age`, size], ...fresh.map((blob) => [blobName(blob.sha256), blob.size] as const)]);
    const index: CopyIndex = { format: 1, size, blobs: manifest.blobs };
    const old = await this.#expired(destination, expected, new Map([[name, index]]), scratch);
    const total = sum(expected) - sum(new Map([...expected].filter(([x]) => old.includes(x))));
    if (total > maxBytes) throw new BoardError('backup_full', { max: Math.round(maxBytes / 1e9), need: Math.ceil(total / 1e9) });

    const running = { done: 0, total: fresh.reduce((all, blob) => all + blob.size, size) };
    this.#running = running;
    await destination.put([await small(scratch, 'board.json', mark), await small(scratch, 'key.age', Buffer.from(key, 'base64'))]);
    let batch: Transfer[] = [];
    let weight = 0;
    const sizes = new Map(fresh.map((blob) => [blobName(blob.sha256), blob.size]));
    const send = async () => {
      await destination.put(batch, ({ name }) => (running.done += sizes.get(name) ?? 0));
      for (const { file } of batch) await rm(file);
      [batch, weight] = [[], 0];
    };
    for (const blob of fresh) {
      const path = join(scratch, blob.sha256);
      await pipeline(await encrypted(createReadStream(this.#folder.blob(blob.sha256)), { recipient }), createWriteStream(path, { mode: 0o600 }));
      batch.push({ file: path, name: blobName(blob.sha256) });
      weight += blob.size;
      if (batch.length >= BATCH_FILES || weight >= BATCH_BYTES) await send();
    }
    await send();
    // The index goes last: a copy with an index is a complete copy.
    await destination.put([{ file, name: `${name}.tbk.age` }, await small(scratch, `${name}.json`, JSON.stringify(index))]);
    // The old copies go only when the new one is whole.
    const now = await destination.list();
    const [missing] = missingIn(now, name, index);
    if (missing) throw new BoardError('backup_damaged', { what: missing });
    await destination.remove(old);
    for (const file of old) now.delete(file);
    return { file: `${name}.tbk.age`, bytes: size, blobs_total: manifest.blobs.length, blobs_new: fresh.length, total_bytes: sum(now), removed: old.length, copies: completeCopies(now).map(madeAt) };
  }

  /**
   * Everything in one file, made while it is sent, so it never takes twice its size here. It is closed with the passphrase of the
   * copies when there is one, because that is the one the owner has at hand. The caller reads `source`, or calls `stop`.
   */
  async single(passphrase: string | undefined): Promise<Single> {
    if (passphrase && this.#secrets.values.backup_key) await this.checkPassphrase(passphrase);
    const scratch = join(this.#folder.tmp, newId());
    await mkdir(scratch, { mode: 0o700 });
    const clean = () => rm(scratch, { recursive: true, force: true });
    try {
      const { manifest, size, start } = await this.#tar('single', scratch, passphrase ? { passphrase } : null);
      const state: SingleState = { done: 0, total: size, state: 'waiting' };
      const source = Readable.from((async function* () {
        try {
          state.state = 'sending';
          for await (const part of await start()) {
            yield part as Buffer;
            state.done = Math.min(size, state.done + (part as Buffer).length);
          }
          state.state = 'done';
        } finally {
          if (state.state !== 'done') state.state = 'failed';
          await clean();
        }
      })(), { objectMode: false });
      const stop = async () => {
        source.on('error', () => {}).destroy(new Error('stopped'));
        if (state.state === 'waiting') state.state = 'failed';
        await clean();
      };
      return { source, size, state, stop, name: `${t('backup.file')}-${new Date(manifest.created_at).toLocaleDateString('sv')}.tbk${passphrase ? '.age' : ''}` };
    } catch (error) {
      await clean();
      throw error;
    }
  }

  /**
   * The whole board in one file in `dir`, closed with the passphrase: what stays of a board that the owner did not choose. It is
   * the same file as `single`, so it opens like one. Returns the path; it never writes over another file.
   */
  aside(passphrase: string, dir: string, label: string): Promise<string> {
    return this.#alone(async (scratch) => {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const { manifest, start } = await this.#tar('single', scratch, { passphrase });
      const part = join(scratch, 'aside.part');
      await pipeline(await start(), createWriteStream(part, { mode: 0o600 }));
      const stem = `${t('backup.file')}-${label.replace(/[^\p{L}\p{N}._-]+/gu, '-')}-${new Date(manifest.created_at).toLocaleDateString('sv')}`;
      for (let n = 1; ; n++) {
        const path = join(dir, `${stem}${n > 1 ? `-${n}` : ''}.tbk.age`);
        if (existsSync(path)) continue;
        await rename(part, path);
        return path;
      }
    });
  }

  async #pack(form: Manifest['form'], scratch: string, key: Key): Promise<{ manifest: Manifest; file: string; size: number }> {
    const { manifest, start } = await this.#tar(form, scratch, key);
    const file = join(scratch, 'copy.tbk');
    await pipeline(await start(), createWriteStream(file, { mode: 0o600 }));
    await rm(join(scratch, 'board.db'));
    return { manifest, file, size: (await stat(file)).size };
  }

  /** `size` is what goes inside: the file is a little bigger. Nothing is read until `start`. */
  async #tar(form: Manifest['form'], scratch: string, key: Key): Promise<{ manifest: Manifest; size: number; start: () => Promise<Readable> }> {
    const copy = join(scratch, 'board.db');
    this.#store.copyTo(copy);
    const { fingerprint, blobs, tip } = inspectCopy(copy);
    const home = this.#home();
    const manifest: Manifest = { format: 1, form, app_version: APP_VERSION, created_at: new Date().toISOString(), fingerprint, blobs, ...(home && { home: { home_id: home.home_id, name: home.name, term: home.term, url: home.url }, tip }) };
    const pack = tar.pack();
    const fill = async () => {
      const text = (name: string, content: string) => new Promise<void>((done, fail) => pack.entry({ name, mode: 0o600 }, content, (error) => (error ? fail(error) : done())));
      const add = async (name: string, path: string) => pipeline(createReadStream(path), pack.entry({ name, size: (await stat(path)).size, mode: 0o600 }));
      await text('manifest.json', JSON.stringify(manifest));
      // Secrets travel only inside an encrypted copy.
      if (key) await text('secrets.json', JSON.stringify(this.#secrets.values));
      if (existsSync(this.#folder.config)) await text('config.json', await readFile(this.#folder.config, 'utf8'));
      await add('board.db', copy);
      if (form === 'single') for (const { sha256 } of blobs) await add(`blobs/${sha256}`, this.#folder.blob(sha256));
      pack.finalize();
    };
    const size = (await stat(copy)).size + (form === 'single' ? blobs.reduce((all, blob) => all + blob.size, 0) : 0);
    const start = () => {
      fill().catch((error: Error) => pack.destroy(error));
      return encrypted(Readable.from(pack), key);
    };
    return { manifest, size, start };
  }

  #target(): Destination {
    if (!this.#address) throw new BoardError('backup_unconfigured');
    return openDestination(this.#address, this.#options);
  }

  /** Keeps the last copy of each of 7 days and of the weeks the owner chose, and the attachments that any of them needs. */
  async #expired(destination: Destination, files: Map<string, number>, known: Map<string, CopyIndex>, scratch: string): Promise<string[]> {
    const copies = completeCopies(files, known).reverse();
    const keep = new Set<string>();
    for (const [size, period] of [[KEEP_DAYS, (name: string) => name.slice(6, 16)], [this.state().weeks + NEWEST_WEEKS, week]] as const) {
      const seen = new Set<string>();
      for (const name of copies) {
        if (seen.size < size && !seen.has(period(name))) {
          seen.add(period(name));
          keep.add(name);
        }
      }
    }
    const needed = new Set<string>();
    for (const name of keep) for (const blob of (known.get(name) ?? (await readIndex(destination, name, scratch))).blobs) needed.add(blobName(blob.sha256));
    return [...files.keys()].filter((file) => {
      if (file.endsWith('.partial')) return true;
      if (file.startsWith('daily/')) return !keep.has(file.replace(/\.(tbk\.age|json)$/, ''));
      return file.startsWith('blobs/') && !needed.has(file);
    });
  }

  /** Looks for everything the newest copy needs. With the passphrase it also opens and checks each file. */
  verify(passphrase: string | undefined): Promise<BackupVerification> {
    return this.#alone(async (scratch) => {
      const destination = this.#target();
      const files = await destination.list();
      const name = completeCopies(files).at(-1);
      if (!name) throw new BoardError('backup_missing');
      const index = await readIndex(destination, name, scratch);
      const missing = missingIn(files, name, index);
      const damaged: string[] = [];
      if (passphrase && !missing.length) {
        const identity = await openKey(await read(destination, 'key.age', scratch), passphrase);
        const target = new DataFolder(join(scratch, 'opened'));
        checkDatabase(target, await unpack(createReadStream(await fetched(destination, `${name}.tbk.age`, scratch)), target, { identity }));
        for (const { sha256 } of index.blobs) {
          const file = await fetched(destination, blobName(sha256), scratch);
          if ((await hashOf(file, { identity })) !== sha256) damaged.push(sha256);
          await rm(file);
        }
      }
      return { copy: name.slice(6), ok: !missing.length && !damaged.length, opened: Boolean(passphrase) && !missing.length, blobs: index.blobs.length, missing, damaged };
    });
  }
}

/** Null when the file cannot be opened. */
async function hashOf(file: string, keys: OpenKeys): Promise<string | null> {
  const hash = createHash('sha256');
  try {
    for await (const part of await decrypted(createReadStream(file), keys)) hash.update(part as Buffer);
    return hash.digest('hex');
  } catch {
    return null;
  }
}

/** What a copy needs and the place does not have whole. Encrypted files are always bigger. */
const missingIn = (files: Map<string, number>, name: string, index: CopyIndex): string[] => [
  ...(files.get(`${name}.tbk.age`) === index.size ? [] : [`${name}.tbk.age`]),
  ...index.blobs.filter((blob) => !((files.get(blobName(blob.sha256)) ?? 0) > blob.size)).map((blob) => blob.sha256),
];

async function small(scratch: string, name: string, content: string | Buffer): Promise<Transfer> {
  const file = join(scratch, newId());
  await writeFile(file, content, { mode: 0o600 });
  return { file, name };
}

/** `daily/2026-01-31T031500Z` as a date. */
const madeAt = (name: string): string => name.slice(6).replace(/T(..)(..)(..)Z/, 'T$1:$2:$3.000Z');

const sum = (files: Map<string, number>) => [...files.values()].reduce((total, size) => total + size, 0);
const stamp = (manifest: Manifest) => `${manifest.created_at.slice(0, 19).replace(/:/g, '')}Z`;
const blobName = (sha256: string) => `blobs/${sha256}.age`;
/** `daily/2026-01-31T…`: weeks start on Monday. */
const week = (name: string): string => String(Math.floor((Date.parse(name.slice(6, 16)) / 86_400_000 + 3) / 7));

const completeCopies = (files: Map<string, number>, known = new Map<string, CopyIndex>()): string[] =>
  [...files.keys()].flatMap((file) => /^(daily\/[\dTZ-]+)\.tbk\.age$/.exec(file)?.[1] ?? []).filter((name) => known.has(name) || files.has(`${name}.json`)).sort();

async function fetched(destination: Destination, name: string, scratch: string): Promise<string> {
  const file = join(scratch, newId());
  await destination.get([{ file, name }]);
  return file;
}

async function read(destination: Destination, name: string, scratch: string): Promise<Buffer> {
  const file = await fetched(destination, name, scratch);
  const content = await readFile(file);
  await rm(file);
  return content;
}

async function readIndex(destination: Destination, name: string, scratch: string): Promise<CopyIndex> {
  const index = JSON.parse((await read(destination, `${name}.json`, scratch)).toString()) as CopyIndex;
  if (index.format !== 1 || index.blobs.some((blob) => !SHA.test(blob.sha256))) throw new BoardError('backup_damaged', { what: `${name}.json` });
  return index;
}

async function text(stream: AsyncIterable<unknown>): Promise<string> {
  const parts: Buffer[] = [];
  for await (const part of stream) parts.push(part as Buffer);
  return Buffer.concat(parts).toString('utf8');
}

function readManifest(content: string): Manifest {
  const manifest = JSON.parse(content) as Manifest;
  if ((manifest.format as number) > 1) throw new BoardError('backup_newer', { found: manifest.format, supported: 1 });
  if (manifest.format !== 1 || !Array.isArray(manifest.blobs) || manifest.blobs.some((blob) => !SHA.test(blob.sha256))) throw new BoardError('backup_damaged', { what: 'manifest.json' });
  const found = manifest.fingerprint.schema_version;
  if (found > SCHEMA_VERSION) throw new BoardError('backup_newer', { found, supported: SCHEMA_VERSION });
  return manifest;
}

/** Only known names are written, so a forged copy cannot place files outside of the folder. */
async function unpack(source: Readable, target: DataFolder, keys: OpenKeys): Promise<Manifest> {
  target.prepare();
  // Before anything else, because not every copy brings a configuration.
  saveRestored(target, {});
  const extract = tar.extract();
  const seen: Reading = { ended: false };
  const reading = pipeline(await decrypted(source, keys, seen), extract);
  reading.catch(() => {});
  let manifest: Manifest | null = null;
  try {
    for await (const entry of extract) {
      const name = entry.header.name;
      const sha = /^blobs\/([0-9a-f]{64})$/.exec(name)?.[1];
      if (name === 'manifest.json') manifest = readManifest(await text(entry));
      else if (name === 'secrets.json') await writeFile(target.secrets, await text(entry), { mode: 0o600 });
      else if (name === 'config.json') saveRestored(target, JSON.parse(await text(entry)) as Partial<ServerConfig>);
      else if (name === 'board.db') await pipeline(entry, createWriteStream(target.database, { mode: 0o600 }));
      else if (sha) await saveBlob(entry as unknown as Readable, target, sha);
      else throw new BoardError('backup_damaged', { what: name });
    }
    await reading;
  } catch (error) {
    throw error instanceof BoardError ? error : whyItFailed(error as Error, seen);
  }
  if (!manifest || !existsSync(target.database)) throw new BoardError('backup_damaged', { what: 'manifest.json' });
  return manifest;
}

async function saveBlob(source: Readable, target: DataFolder, sha256: string): Promise<void> {
  const hash = createHash('sha256');
  await mkdir(dirname(target.blob(sha256)), { recursive: true, mode: 0o700 });
  const measure = new Transform({
    transform(part: Buffer, _encoding, done) {
      hash.update(part);
      done(null, part);
    },
  });
  await pipeline(source, measure, createWriteStream(target.blob(sha256), { mode: 0o600 }));
  if (hash.digest('hex') !== sha256) throw new BoardError('backup_damaged', { what: sha256 });
}

function checkDatabase(target: DataFolder, manifest: Manifest): Fingerprint {
  const { fingerprint } = inspectCopy(target.database);
  if (JSON.stringify(fingerprint) !== JSON.stringify(manifest.fingerprint)) throw new BoardError('backup_damaged', { what: 'board.db' });
  return fingerprint;
}

/**
 * Rebuilds a board in an empty folder, with its copies paused. `source` is a single file, or a destination: then it uses
 * its newest daily copy, or the one named in `copy`.
 */
export async function restore(source: string, targetPath: string, options: { passphrase?: string | undefined; copy?: string | undefined; sshConfig?: string | undefined } = {}): Promise<{ copy: string; fingerprint: Fingerprint; origin: CopyOrigin; linked: boolean }> {
  if (existsSync(targetPath) && (await readdir(targetPath)).length) throw new BoardError('target_not_empty');
  const target = new DataFolder(resolve(targetPath));
  target.prepare();
  try {
    const isFile = !source.startsWith('sftp://') && (await stat(source)).isFile();
    const result = isFile ? { copy: source, manifest: await openSingle(createReadStream(source), target, options.passphrase) } : await restoreDaily(openDestination(source, options), target, options);
    target.prepare();
    const { home, tip } = result.manifest;
    const linked = existsSync(target.secrets);
    // A restored board only reads until its owner takes it: the one it came from may still be in use.
    arrivingHome(target, { home, tip }, linked);
    return { copy: result.copy, fingerprint: result.manifest.fingerprint, origin: { home, tip }, linked };
  } catch (error) {
    await rm(target.root, { recursive: true, force: true });
    throw error;
  }
}

/** Reads only the beginning of a single file, where the manifest is. */
export async function checkSingle(start: Readable, passphrase: string | undefined): Promise<CopyInfo> {
  const source = await decrypted(start, { passphrase });
  const extract = tar.extract();
  pipeline(source, extract).catch(() => {});
  try {
    for await (const entry of extract) {
      if (entry.header.name !== 'manifest.json') break;
      const manifest = readManifest(await text(entry));
      if (manifest.form !== 'single') throw new BoardError('backup_part');
      return { created_at: manifest.created_at, projects: manifest.fingerprint.tables.projects?.rows ?? 0, home: manifest.home?.name ?? null };
    }
  } catch (error) {
    if (error instanceof BoardError) throw error;
  } finally {
    source.destroy();
  }
  throw new BoardError('backup_unknown');
}

/** Writes a single file into an empty folder, and checks all of it. */
export async function openSingle(source: Readable, target: DataFolder, passphrase: string | undefined): Promise<Manifest> {
  const manifest = await unpack(source, target, { passphrase });
  for (const { sha256 } of manifest.blobs) if (!existsSync(target.blob(sha256))) throw new BoardError('backup_damaged', { what: sha256 });
  checkDatabase(target, manifest);
  return manifest;
}

async function restoreDaily(destination: Destination, target: DataFolder, { passphrase, copy }: { passphrase?: string | undefined; copy?: string | undefined }) {
  const copies = completeCopies(await destination.list());
  const name = copy ? copies.find((x) => x === `daily/${copy}`) : copies.at(-1);
  if (!name) throw new BoardError('backup_missing');
  const identity = await openKey(await read(destination, 'key.age', target.tmp), passphrase);
  try {
    // Unpacking empties the temporary folder, so the copy waits next to it.
    const file = join(target.root, 'copy.tbk.age');
    await rename(await fetched(destination, `${name}.tbk.age`, target.tmp), file);
    const manifest = await unpack(createReadStream(file), target, { identity });
    await rm(file);
    for (let at = 0; at < manifest.blobs.length; at += BATCH_FILES) {
      const batch = manifest.blobs.slice(at, at + BATCH_FILES).map(({ sha256 }) => ({ sha256, name: blobName(sha256), file: join(target.tmp, sha256) }));
      await destination.get(batch);
      for (const { sha256, file } of batch) {
        await saveBlob(await decrypted(createReadStream(file), { identity }), target, sha256);
        await rm(file);
      }
    }
    checkDatabase(target, manifest);
    return { copy: name.slice(6), manifest };
  } catch (error) {
    // The newest one is damaged: it says which one comes before, and brings it only when asked.
    const before = copies[copies.indexOf(name) - 1];
    if (copy || !before || !(error instanceof BoardError) || !['backup_damaged', 'backup_cut'].includes(error.code)) throw error;
    throw new BoardError('backup_day_damaged', { day: madeAtText(name), previous: madeAtText(before), copy: before.slice(6) }, { copy: name.slice(6), previous: before.slice(6) });
  }
}

/** «9 de diciembre a las 3:00», in the time of this computer. */
function madeAtText(name: string): string {
  const at = new Date(madeAt(name));
  return `${at.toLocaleDateString('es', { day: 'numeric', month: 'long' })} a las ${at.toLocaleTimeString('es', { hour: 'numeric', minute: '2-digit' })}`;
}
