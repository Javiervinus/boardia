// Node for the desktop app, which runs the server with it: node scripts/fetch-node.ts [target triple…]
// Downloads the official build, compares it with the published fingerprints and leaves it where Tauri
// looks for `bundle.externalBin`: apps/desktop/src-tauri/binaries/boardia-node-<triple>[.exe].
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** The same version as the server that runs the board today. */
const VERSION = '26.14.0';
const BASE = `https://nodejs.org/dist/v${VERSION}`;

/** Where each target finds node inside the official files. */
const TARGETS: Record<string, { file: string; inside?: string }> = {
  'aarch64-apple-darwin': { file: `node-v${VERSION}-darwin-arm64.tar.gz`, inside: `node-v${VERSION}-darwin-arm64/bin/node` },
  'x86_64-apple-darwin': { file: `node-v${VERSION}-darwin-x64.tar.gz`, inside: `node-v${VERSION}-darwin-x64/bin/node` },
  'x86_64-pc-windows-msvc': { file: 'win-x64/node.exe' },
  'aarch64-pc-windows-msvc': { file: 'win-arm64/node.exe' },
  'x86_64-unknown-linux-gnu': { file: `node-v${VERSION}-linux-x64.tar.gz`, inside: `node-v${VERSION}-linux-x64/bin/node` },
  'aarch64-unknown-linux-gnu': { file: `node-v${VERSION}-linux-arm64.tar.gz`, inside: `node-v${VERSION}-linux-arm64/bin/node` },
};

const folder = join(import.meta.dirname, '..', 'apps', 'desktop', 'src-tauri', 'binaries');
const wanted = process.argv.slice(2);
const triples = wanted.length ? wanted : [execFileSync('rustc', ['--print', 'host-tuple'], { encoding: 'utf8' }).trim()];

const download = async (path: string): Promise<Buffer> => {
  const response = await fetch(`${BASE}/${path}`);
  if (!response.ok) throw new Error(`${BASE}/${path}: ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
};

const sums = new Map(
  (await download('SHASUMS256.txt'))
    .toString()
    .trim()
    .split('\n')
    .map((line) => line.split(/\s+/).reverse() as [string, string]),
);

mkdirSync(folder, { recursive: true });
for (const triple of triples) {
  const target = TARGETS[triple];
  if (!target) throw new Error(`No Node build for ${triple}`);
  const out = join(folder, `boardia-node-${triple}${triple.includes('windows') ? '.exe' : ''}`);
  if (existsSync(out)) {
    console.log(`${out} (already there)`);
    continue;
  }
  const body = await download(target.file);
  const sum = createHash('sha256').update(body).digest('hex');
  if (sum !== sums.get(target.file)) throw new Error(`${target.file}: the fingerprint does not match the published one`);
  const scratch = mkdtempSync(join(tmpdir(), 'task-board-node-'));
  try {
    if (target.inside) {
      writeFileSync(join(scratch, 'node.tar.gz'), body);
      execFileSync('tar', ['-xzf', join(scratch, 'node.tar.gz'), '-C', scratch, target.inside]);
      copyFileSync(join(scratch, target.inside), `${out}.part`);
    } else writeFileSync(`${out}.part`, body);
    chmodSync(`${out}.part`, 0o755);
    renameSync(`${out}.part`, out);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  console.log(out);
}
