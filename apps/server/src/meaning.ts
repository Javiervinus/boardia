import { fork, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { MeaningState, SimilarTask } from '@task-board/core';
import * as db from '@task-board/db';

/** A search, a text kept in the index, or a new task compared with the ones there. */
export type MeaningKind = 'query' | 'passage' | 'same';

/** How each kind of text is put to the model, with `{text}` where the text goes. What the e5 models were trained with, unless the component says otherwise. */
export const PROMPTS: Record<MeaningKind, string> = { query: 'query: {text}', passage: 'passage: {text}', same: 'query: {text}' };

/** Where the model runs, as the engine said it. */
export interface EngineInfo {
  /** `cuda`, `metal`, `vulkan`, or false on the processor. */
  gpu: string | false;
  devices: string[];
  gpuLayers: number;
  threads: number;
  /** The lines of the engine about the device. */
  lines: string[];
}

/** Turns text into vectors of length 1. The real one is a process with the local model; tests give their own. */
export interface Embedder {
  /** The model, its file and its version: kept with each vector. */
  readonly model: string;
  embed(texts: string[], kind: MeaningKind): Promise<Float32Array[]>;
  /** Null until the model was loaded once. */
  engine(): EngineInfo | null;
  close(): Promise<void>;
}

/** What the optional component leaves in its folder, beside the engine in `node_modules`. */
interface Component {
  model: string;
  version: string;
  file: string;
  /** How the model wants each kind of text, when not as `PROMPTS`. */
  prompts?: Partial<Record<MeaningKind, string>>;
}

/** The component in `<data>/meaning`, or where `TASKBOARD_MEANING` says. Null when it is not installed: the search goes by words. */
export function findEmbedder(dataRoot: string): Embedder | null {
  const folder = process.env.TASKBOARD_MEANING || join(dataRoot, 'meaning');
  const file = join(folder, 'component.json');
  if (!existsSync(file)) return null;
  try {
    const component = JSON.parse(readFileSync(file, 'utf8')) as Component;
    if (!existsSync(join(folder, component.file)) || !existsSync(join(folder, 'node_modules', 'node-llama-cpp'))) return null;
    return new ModelProcess(folder, component);
  } catch {
    return null;
  }
}

/** Minutes without use after which the model leaves the video card, so games and other programs have it back. */
const IDLE_MS = Number(process.env.TASKBOARD_MEANING_IDLE_MS) || 5 * 60_000;
/** After the model fails to load, it is not tried again for a while. */
const RETRY_MS = 10 * 60_000;

/** The beside file in the bundle of the desktop app, or the source in the repository. */
function workerPath(): string {
  const bundled = new URL('./embedder.mjs', import.meta.url);
  return fileURLToPath(existsSync(bundled) ? bundled : new URL('./embedder.ts', import.meta.url));
}

class ModelProcess implements Embedder {
  readonly model: string;
  readonly #folder: string;
  readonly #file: string;
  readonly #prompts: Record<MeaningKind, string>;
  #child: ChildProcess | null = null;
  #ready: Promise<void> | null = null;
  #engine: EngineInfo | null = null;
  #failedAt = 0;
  #failure = '';
  #idle: NodeJS.Timeout | undefined;
  #next = 1;
  readonly #waiting = new Map<number, { done: (vectors: Float32Array[]) => void; fail: (error: Error) => void }>();

  constructor(folder: string, component: Component) {
    this.#folder = folder;
    this.#file = component.file;
    this.#prompts = { ...PROMPTS, ...component.prompts };
    this.model = `${component.model}@${component.version}`;
  }

  engine = () => this.#engine;

  #start(): Promise<void> {
    if (this.#ready) return this.#ready;
    if (Date.now() - this.#failedAt < RETRY_MS) return Promise.reject(new Error(this.#failure));
    const child = fork(workerPath(), [], {
      env: { ...process.env, TASKBOARD_MEANING_DIR: this.#folder, TASKBOARD_MEANING_MODEL: this.#file, TASKBOARD_MEANING_PROMPTS: JSON.stringify(this.#prompts) },
      execArgv: [],
      serialization: 'advanced',
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });
    this.#child = child;
    let errors = '';
    child.stderr?.on('data', (chunk: Buffer) => void (errors = `${errors}${chunk}`.slice(-2000)));
    this.#ready = new Promise<void>((ready, fail) => {
      child.on('message', (message: { type?: string; id?: number; vectors?: Float32Array[]; error?: string } & Partial<EngineInfo>) => {
        if (message.type === 'ready') {
          this.#engine = { gpu: message.gpu ?? false, devices: message.devices ?? [], gpuLayers: message.gpuLayers ?? 0, threads: message.threads ?? 0, lines: message.lines ?? [] };
          console.log(`meaning: ${this.model} on ${this.#engine.gpu || 'cpu'}${this.#engine.devices.length ? ` (${this.#engine.devices.join(', ')})` : ''}`);
          ready();
        } else if (message.type === 'failed') fail(new Error(message.error));
        else if (message.id !== undefined) {
          const waiting = this.#waiting.get(message.id);
          this.#waiting.delete(message.id);
          if (message.error !== undefined) waiting?.fail(new Error(message.error));
          else waiting?.done(message.vectors ?? []);
          if (!this.#waiting.size) this.#rest();
        }
      });
      child.on('exit', (code) => {
        const why = new Error(`meaning: the model process ended (${code ?? 'signal'})${errors.trim() ? `: ${errors.trim().split('\n').at(-1)}` : ''}`);
        if (this.#child === child) {
          this.#child = null;
          this.#ready = null;
        }
        for (const waiting of this.#waiting.values()) waiting.fail(why);
        this.#waiting.clear();
        fail(why);
      });
    });
    this.#ready.catch((error: Error) => {
      this.#failedAt = Date.now();
      this.#failure = error.message;
      console.error(error.message);
    });
    return this.#ready;
  }

  /** Lets the model go after a while without work. */
  #rest(): void {
    clearTimeout(this.#idle);
    this.#idle = setTimeout(() => void this.close(), IDLE_MS);
    this.#idle.unref();
  }

  async embed(texts: string[], kind: MeaningKind): Promise<Float32Array[]> {
    if (!texts.length) return [];
    clearTimeout(this.#idle);
    await this.#start();
    const id = this.#next++;
    return new Promise((done, fail) => {
      this.#waiting.set(id, { done, fail });
      this.#child!.send({ id, texts, kind });
    });
  }

  async close(): Promise<void> {
    clearTimeout(this.#idle);
    const child = this.#child;
    if (!child) return;
    this.#child = null;
    this.#ready = null;
    const ended = new Promise<void>((done) => child.once('exit', () => done()));
    child.disconnect?.();
    const kill = setTimeout(() => child.kill('SIGKILL'), 5000);
    await ended;
    clearTimeout(kill);
  }
}

/** How many texts go to the model at once while indexing. */
const BATCH = 16;
/** Changes are gathered for a moment before their vectors are made. */
const SETTLE_MS = 3000;
/** A search does not wait longer than this for the meaning of its words: it answers by words alone. */
const QUERY_MS = 6000;
/** How close counts, for one model: each model spreads its scores its own way. */
export interface Floors {
  /** Below this, a task is not like a new one («parecidas»). */
  similar: db.Floor;
  /** Below this, a title being written gets no «Ya hay una parecida»: one line, so only an almost sure copy. */
  twin: db.Floor;
  /** Below this, a search does not take something for what its words mean. */
  search: db.Floor;
  /** When the one or two words of a search were found too, it is mostly a name looked up: what only the meaning adds must be this close. */
  sure: db.Floor;
  /** When not every word was found, what has only some of them must mean at least this much. */
  noise: db.Floor;
}

/**
 * Measured on a board of about 200 texts in Spanish, with searches and new tasks that share no words with the task they
 * mean (centered scores; the raw ones are for boards too small to center).
 */
const FLOORS: Record<string, Floors> = {
  // What was meant scored 0.34 to 0.50 for a new task and 0.23 to 0.50 for a search; what only shared the subject up to
  // 0.31, what shared one word by chance under 0.17, and a text about nothing on the board under 0.12. Raw: meant 0.85 to
  // 0.90, the rest of the subject up to 0.87, the middle of the board 0.80.
  // A title written again in other words, on a real board (137 tasks): 0.34 to 0.62, most over 0.46; another
  // task of the same subject, or the same words in another project, up to 0.36. At 0.40, 6 of 10 copies warn and none of
  // 10 other titles does: better quiet than one warning too many.
  'multilingual-e5-large-instruct-q8_0': {
    similar: { centered: 0.32, raw: 0.865 },
    twin: { centered: 0.4, raw: 0.89 },
    search: { centered: 0.22, raw: 0.85 },
    sure: { centered: 0.33, raw: 0.87 },
    noise: { centered: 0.18, raw: 0.82 },
  },
  // The first model, smaller. What was meant scored 0.25 to 0.40, unrelated texts under 0.21 and up to 0.29 for a new
  // task; names alone up to 0.29; what shared one word by chance under 0.16.
  // Its warning is not measured on a real board: the same step over «similar» as the large one.
  'multilingual-e5-small-q8_0': {
    similar: { centered: 0.3, raw: 0.9 },
    twin: { centered: 0.38, raw: 0.925 },
    search: { centered: 0.24, raw: 0.85 },
    sure: { centered: 0.32, raw: 0.88 },
    noise: { centered: 0.15, raw: 0.8 },
  },
};
const DEFAULT_MODEL = 'multilingual-e5-small-q8_0';

/** The floors of a model, by its name without the version; a model not measured gets the ones of the first one. */
export const floorsOf = (model: string): Floors => FLOORS[model.split('@')[0]!] ?? FLOORS[DEFAULT_MODEL]!;

const within = <T>(work: Promise<T>, ms: number): Promise<T | null> =>
  Promise.race([work, new Promise<null>((done) => setTimeout(() => done(null), ms).unref())]).catch(() => null);

/** The vectors of one open board, kept up to date with its text, and what is asked of them. */
export class Meaning {
  readonly #store: db.Store;
  readonly #embedder: Embedder | null;
  #state: MeaningState['state'];
  #error: string | undefined;
  #counts = { done: 0, total: 0 };
  #timer: NodeJS.Timeout | undefined;
  #running: Promise<void> | null = null;
  #stopped = false;

  constructor(store: db.Store, embedder: Embedder | null, stopped: AbortSignal) {
    this.#store = store;
    this.#embedder = embedder;
    this.#state = embedder ? 'indexing' : 'off';
    if (!embedder) return;
    const off = store.onEvents(() => this.#soon());
    stopped.addEventListener('abort', () => {
      this.#stopped = true;
      clearTimeout(this.#timer);
      off();
    });
    this.#soon(0);
  }

  get on(): boolean {
    return !!this.#embedder;
  }

  status(): MeaningState {
    const engine = this.#embedder?.engine() ?? null;
    return {
      state: this.#state,
      model: this.#embedder?.model ?? null,
      device: engine ? (engine.gpu ? `${engine.gpu}${engine.devices.length ? `: ${engine.devices.join(', ')}` : ''}` : 'cpu') : null,
      ...this.#counts,
      ...(this.#error && { error: this.#error }),
    };
  }

  /** Makes the vectors that are missing. Resolves when there are none left, changes made before the call included. */
  async index(): Promise<void> {
    if (!this.#embedder) return;
    while (this.#running) await this.#running;
    this.#running = this.#run().finally(() => (this.#running = null));
    return this.#running;
  }

  #soon(ms = SETTLE_MS): void {
    if (this.#stopped) return;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.index(), ms);
    this.#timer.unref();
  }

  async #run(): Promise<void> {
    const embedder = this.#embedder!;
    const store = this.#store;
    try {
      store.write(store.system, null, (x) => db.dropStaleVectors(x, embedder.model));
      for (;;) {
        if (this.#stopped) return;
        const { passages, total, done } = store.read(store.system, (x) => db.passagesToMake(x, embedder.model, BATCH));
        this.#counts = { done, total };
        if (!passages.length) break;
        // A few changes do not make the search say it is getting ready: only the first round, or many at once.
        if (this.#state !== 'ready' || total - done > BATCH) this.#state = 'indexing';
        const vectors = await embedder.embed(passages.map((p) => p.text), 'passage');
        if (this.#stopped) return;
        store.write(store.system, null, (x) => db.saveVectors(x, embedder.model, passages.map((passage, i) => ({ passage, vector: vectors[i]! }))));
      }
      this.#state = 'ready';
      this.#error = undefined;
    } catch (error) {
      this.#state = 'failed';
      this.#error = (error as Error).message;
    }
  }

  /** What a search means, or null when there is no model or it takes too long. */
  async query(text: string): Promise<db.SearchOptions['meaning']> {
    if (!this.#embedder || !text) return null;
    const vectors = await within(this.#embedder.embed([text], 'query'), QUERY_MS);
    if (!vectors?.[0]) return null;
    const floors = floorsOf(this.#embedder.model);
    return { vector: vectors[0], model: this.#embedder.model, min: floors.search, sure: floors.sure, noise: floors.noise };
  }

  /** The open task that means almost the same as a title not saved yet, if one is that close. Empty without a model or when it takes too long. */
  async like(caller: db.Caller, title: string): Promise<SimilarTask[]> {
    const embedder = this.#embedder;
    const text = title.trim();
    if (!embedder || this.#state !== 'ready' || text.length < 3) return [];
    const vectors = await within(embedder.embed([text], 'same'), QUERY_MS);
    if (!vectors?.[0]) return [];
    const near = this.#store.read(caller, (x) => db.similarTasks(x, vectors[0]!, embedder.model, '', floorsOf(embedder.model).twin));
    // One line under the title: the closest open one, or none.
    return near.filter((task) => task.category !== 'done' && task.category !== 'canceled').slice(0, 1);
  }

  /** Tasks that mean about the same as a new one, among those its author can read. Empty without a model. */
  async similar(caller: db.Caller, taskId: string): Promise<SimilarTask[]> {
    const embedder = this.#embedder;
    if (!embedder) return [];
    const text = this.#store.read(caller, (x) => db.taskPassage(x, taskId));
    if (!text) return [];
    const vectors = await within(embedder.embed([text], 'same'), QUERY_MS);
    if (!vectors?.[0]) return [];
    return this.#store.read(caller, (x) => db.similarTasks(x, vectors[0]!, embedder.model, taskId, floorsOf(embedder.model).similar));
  }
}
