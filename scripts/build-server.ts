// The server in one file, for the desktop app to carry with Node beside it: node scripts/build-server.ts
// Leaves dist/server/server.mjs with its migrations and the web app beside it. Run `pnpm ui:build` before.
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'rolldown';

const root = join(import.meta.dirname, '..');
const folder = join(root, 'dist', 'server');
rmSync(folder, { recursive: true, force: true });
mkdirSync(folder, { recursive: true });
const bundle = (from: string, to: string) => build({ input: join(root, 'apps', 'server', 'src', from), platform: 'node', output: { file: join(folder, to), format: 'esm', codeSplitting: false } });
await bundle('main.ts', 'server.mjs');
// The process of the search by meaning, started apart only when the component is there.
await bundle('embedder.ts', 'embedder.mjs');
// The same code as a library, only for the tests: TASKBOARD_BUNDLE=1 pnpm test runs them against it.
if (process.argv.includes('--test')) await bundle('index.ts', 'index.mjs');
cpSync(join(root, 'packages', 'db', 'migrations'), join(folder, 'migrations'), { recursive: true });
cpSync(join(root, 'packages', 'ui-web', 'dist'), join(folder, 'web'), { recursive: true });
console.log(folder);
