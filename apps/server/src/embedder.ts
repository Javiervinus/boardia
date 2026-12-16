/**
 * The process that turns text into vectors with the local model, apart from the server: what it loads (the engine
 * and the model, in the video card when there is one) goes away with it when the server lets it go.
 *
 * Takes `{ id, texts, kind }` and answers `{ id, vectors }` or `{ id, error }`. First it says `{ type: 'ready', ... }`.
 */
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

type Kind = 'query' | 'passage' | 'same';
interface Ask {
  id: number;
  texts: string[];
  kind: Kind;
}

/** The little of node-llama-cpp used here. It is not a dependency of the board: it lives in the optional component. */
interface Engine {
  LlamaLogLevel: { info: string };
  getLlama(options: object): Promise<Llama>;
}
interface Llama {
  gpu: string | false;
  getGpuDeviceNames(): Promise<string[]>;
  loadModel(options: { modelPath: string; gpuLayers?: number }): Promise<{
    trainContextSize: number;
    gpuLayers: number;
    createEmbeddingContext(options: { contextSize: number; threads: number }): Promise<{
      calculateInputLength(text: string): number;
      getEmbeddingFor(text: string): Promise<{ vector: readonly number[] }>;
    }>;
  }>;
}

const folder = process.env.TASKBOARD_MEANING_DIR;
const modelFile = process.env.TASKBOARD_MEANING_MODEL;
/** How the model wants each kind of text, with `{text}` where it goes (see `PROMPTS` in meaning.ts). */
const prompts = JSON.parse(process.env.TASKBOARD_MEANING_PROMPTS || '{}') as Partial<Record<Kind, string>>;
const say = (message: object) => process.send!(message);

/** The lines of the engine that say where it runs, as it says them. */
const lines: string[] = [];
const WHERE = /cuda|metal|vulkan|gpu|offload|cpu/i;

async function start() {
  if (!folder || !modelFile || !process.send) throw new Error('embedder: missing TASKBOARD_MEANING_DIR or TASKBOARD_MEANING_MODEL');
  const engine = (await import(pathToFileURL(join(folder, 'node_modules', 'node-llama-cpp', 'dist', 'index.js')).href)) as Engine;
  const { getLlama, LlamaLogLevel } = engine;
  const cores = availableParallelism();
  const logger = (_level: unknown, message: string) => {
    const line = message.trim();
    if (line && WHERE.test(line) && lines.length < 12) lines.push(line);
  };
  const base = { build: 'never', logLevel: LlamaLogLevel.info, logger } as const;
  const wanted = process.env.TASKBOARD_MEANING_GPU;
  // CUDA first: on Linux the automatic choice can miss it (as under WSL). Then whatever the system has: Metal on a Mac, Vulkan, or the processor.
  let llama: Llama | undefined;
  if (wanted !== 'cpu' && process.platform !== 'darwin') {
    try {
      llama = await getLlama({ ...base, gpu: 'cuda', maxThreads: 2 });
    } catch {
      llama = undefined;
    }
  }
  // Without a video card it shares the processor: a quarter of it at most, so the computer stays usable.
  const cpuThreads = Math.max(1, Math.floor(cores / 4));
  llama ??= await getLlama({ ...base, gpu: wanted === 'cpu' ? false : 'auto', maxThreads: cpuThreads });
  const gpu = llama.gpu;
  const model = await llama.loadModel({ modelPath: join(folder, modelFile), ...(gpu === false && { gpuLayers: 0 }) });
  const size = model.trainContextSize;
  const context = await model.createEmbeddingContext({ contextSize: size, threads: gpu === false ? cpuThreads : 2 });
  const devices = gpu === false ? [] : await llama.getGpuDeviceNames().catch(() => []);
  say({ type: 'ready', gpu, devices, gpuLayers: model.gpuLayers, threads: gpu === false ? cpuThreads : 2, lines });

  /** What does not fit is cut: the start of a text says the most of it. The engine needs one place left in the context. */
  const fit = (text: string): string => {
    let out = text;
    for (let length = context.calculateInputLength(out); length >= size; length = context.calculateInputLength(out)) out = out.slice(0, Math.floor((out.length * (size - 1)) / length) - 8);
    return out;
  };
  const embed = async (text: string): Promise<Float32Array> => {
    const vector = Float32Array.from((await context.getEmbeddingFor(fit(text))).vector);
    let norm = 0;
    for (const x of vector) norm += x * x;
    norm = Math.sqrt(norm) || 1;
    for (let i = 0; i < vector.length; i++) vector[i] = vector[i]! / norm;
    return vector;
  };

  // One at a time, in order: the model works on one text at once anyway.
  let queue = Promise.resolve();
  process.on('message', (ask: Ask) => {
    queue = queue.then(async () => {
      try {
        const vectors: Float32Array[] = [];
        // The model was trained to tell a question from a text by the words around it.
        const prompt = prompts[ask.kind] ?? `${ask.kind === 'same' ? 'query' : ask.kind}: {text}`;
        for (const text of ask.texts) vectors.push(await embed(prompt.replace('{text}', () => text)));
        say({ id: ask.id, vectors });
      } catch (error) {
        say({ id: ask.id, error: String((error as Error)?.message ?? error) });
      }
    });
  });
  process.on('disconnect', () => process.exit(0));
}

start().catch((error: unknown) => {
  process.send?.({ type: 'failed', error: String((error as Error)?.message ?? error), lines });
  process.exit(1);
});
