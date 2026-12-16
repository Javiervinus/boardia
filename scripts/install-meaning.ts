// The optional component of the search by meaning: node scripts/install-meaning.ts --data <data folder> [--model <file.gguf>]
// Leaves <data>/meaning with the engine (node-llama-cpp, MIT) and the model (multilingual-e5-large-instruct, MIT, Q8_0 in GGUF),
// with only the native files this computer uses. The server finds it when it starts. Nothing of the board leaves the computer:
// the engine and the model are downloaded once, and then everything runs here.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, createReadStream, createWriteStream, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const ENGINE = 'node-llama-cpp@3.22.4';
// The large instruct model found what a search meant 13 times in 14 among the first three, against 9 for the small one
// that came first (multilingual-e5-small-q8_0, sha256 e011debc…), for twice its time per text and about 600 MB.
const MODEL = {
  name: 'multilingual-e5-large-instruct-q8_0',
  url: 'https://huggingface.co/Ralriki/multilingual-e5-large-instruct-GGUF/resolve/f43c843a00e7c3bdd087cbaf481464c1fa7fb37d/multilingual-e5-large-instruct-q8_0.gguf',
  sha256: '2fa4f519b83ecd31a35265b9dd43790bf0abd1ff942e7b982861ee674dc7bec8',
  file: 'model.gguf',
  // How it was trained: an instruction before what is asked, and the texts it searches as they are.
  prompts: {
    query: 'Instruct: Given a search query, retrieve the task it refers to\nQuery: {text}',
    passage: '{text}',
    same: 'Instruct: Given a new task, retrieve existing tasks that describe the same work\nQuery: {text}',
  },
};

const { values } = parseArgs({ options: { data: { type: 'string' }, model: { type: 'string' }, cpu: { type: 'boolean' } } });
if (!values.data) throw new Error('usage: node scripts/install-meaning.ts --data <data folder> [--model <file.gguf>] [--cpu]');
const target = join(values.data, 'meaning');
const work = `${target}.new`;
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });
const log = (line: string) => console.log(`meaning: ${line}`);

// The engine, without running anything of its own: its native files come in the packages of each system.
writeFileSync(join(work, 'package.json'), `${JSON.stringify({ private: true, type: 'module' }, null, 2)}\n`);
const windows = process.platform === 'win32';
execFileSync(windows ? 'npm.cmd' : 'npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--omit=dev', '--save-exact', ENGINE], { cwd: work, stdio: 'inherit', shell: windows });

// Only the packages of this system and processor: npm brings others that say they fit.
const own = `${{ win32: 'win', darwin: 'mac', linux: 'linux' }[process.platform as string] ?? process.platform}-${process.arch}`;
const natives = join(work, 'node_modules', '@node-llama-cpp');
const packages = () => (existsSync(natives) ? readdirSync(natives) : []);
for (const name of packages()) if (name !== own && !name.startsWith(`${own}-`)) rmSync(join(natives, name), { recursive: true });

/** Which video card the engine loads with what is left, or null. Asked in another process: a failed load can take the process with it.
 * From a file and not with `-e`: the engine tests its native files in a child process that inherits the flags of this one. */
const probeFile = join(work, 'probe.mjs');
writeFileSync(
  probeFile,
  `const { getLlama } = await import(${JSON.stringify(pathToFileURL(join(work, 'node_modules', 'node-llama-cpp', 'dist', 'index.js')).href)});
const llama = await getLlama({ gpu: JSON.parse(process.argv[2]), build: 'never', logLevel: 'disabled' });
process.stdout.write(JSON.stringify({ gpu: llama.gpu }));
await llama.dispose();
`,
);
function probe(gpu: string | false): string | false | null {
  try {
    const out = execFileSync(process.execPath, [probeFile, JSON.stringify(gpu)], { stdio: ['ignore', 'pipe', 'ignore'], timeout: 120_000 }).toString();
    return (JSON.parse(out) as { gpu: string | false }).gpu;
  } catch {
    return null;
  }
}
/** Takes a file or folder away and keeps it away only if the engine still loads `gpu` without it. */
function without(path: string, gpu: string): boolean {
  if (!existsSync(path)) return false;
  renameSync(path, `${path}.off`);
  if (probe(gpu) === gpu) {
    rmSync(`${path}.off`, { recursive: true });
    return true;
  }
  renameSync(`${path}.off`, path);
  return false;
}
const drop = (...names: string[]) => names.forEach((name) => rmSync(join(natives, name), { recursive: true, force: true }));

let gpu: string | false = false;
if (process.platform === 'darwin') gpu = probe('metal') === 'metal' ? 'metal' : false;
else if (!values.cpu && probe('cuda') === 'cuda') {
  gpu = 'cuda';
  drop(`${own}-vulkan`);
  // There are two builds for CUDA: the newest one and, apart, one for the older CUDA that more computers have. One stays.
  const main = join(natives, `${own}-cuda`, 'bins', `${own}-cuda`, windows ? 'ggml-cuda.dll' : 'libggml-cuda.so');
  if (!without(join(natives, `${own}-cuda-ext`), 'cuda')) without(main, 'cuda');
} else {
  drop(`${own}-cuda`, `${own}-cuda-ext`);
  if (!values.cpu && probe('vulkan') === 'vulkan') gpu = 'vulkan';
  else drop(`${own}-vulkan`);
}

// The source of llama.cpp, only for building the engine here, which the server never does (`build: 'never'`).
rmSync(join(work, 'node_modules', 'node-llama-cpp', 'llama', 'gitRelease.bundle'), { force: true });
// The build for the video card repeats files of the one for the processor, which stays in case the card fails: once on disk.
const ownBins = join(natives, own, 'bins', own);
for (const name of packages().filter((name) => name !== own)) {
  const bins = join(natives, name, 'bins', name);
  if (!existsSync(ownBins) || !existsSync(bins)) continue;
  for (const file of readdirSync(bins)) {
    const [copy, original] = [join(bins, file), join(ownBins, file)];
    if (!existsSync(original) || !statSync(copy).isFile() || !readFileSync(copy).equals(readFileSync(original))) continue;
    try {
      rmSync(copy);
      linkSync(original, copy);
    } catch {
      copyFileSync(original, copy);
    }
  }
}
if (gpu && probe(gpu) !== gpu) throw new Error(`meaning: the engine no longer loads on ${gpu} (${work})`);
log(`engine ${ENGINE} on ${gpu || 'cpu'}${gpu && probe(false) === false ? ', and on the processor if the card fails' : ''}`);
rmSync(probeFile);

// The model, checked byte by byte against the one that was measured.
const modelPath = join(work, MODEL.file);
const hash = createHash('sha256');
const hashing = new Transform({
  transform(chunk: Buffer, _, done) {
    hash.update(chunk);
    done(null, chunk);
  },
});
if (values.model) await pipeline(createReadStream(values.model), hashing, createWriteStream(modelPath));
else {
  const response = await fetch(MODEL.url, { redirect: 'follow' });
  if (!response.ok || !response.body) throw new Error(`meaning: the model did not download (${response.status})`);
  await pipeline(Readable.fromWeb(response.body as never), hashing, createWriteStream(modelPath));
}
const sum = hash.digest('hex');
if (sum !== MODEL.sha256) {
  rmSync(work, { recursive: true, force: true });
  throw new Error(`meaning: the model is not the expected one (sha256 ${sum})`);
}
writeFileSync(join(work, 'component.json'), `${JSON.stringify({ model: MODEL.name, version: MODEL.sha256.slice(0, 12), file: MODEL.file, prompts: MODEL.prompts, engine: ENGINE, gpu }, null, 2)}\n`);

// In place at once: a server that starts meanwhile finds the old one or the new one, never half.
rmSync(`${target}.old`, { recursive: true, force: true });
if (existsSync(target)) renameSync(target, `${target}.old`);
renameSync(work, target);
rmSync(`${target}.old`, { recursive: true, force: true });

const counted = new Set<string>();
const size = (path: string): number => {
  const info = statSync(path);
  if (info.isDirectory()) return readdirSync(path).reduce((sum, name) => sum + size(join(path, name)), 0);
  const key = `${info.dev}:${info.ino}`;
  if (counted.has(key)) return 0;
  counted.add(key);
  return info.size;
};
log(`installed in ${target} (${Math.round(size(target) / 1e6)} MB). Restart the server to use it.`);
