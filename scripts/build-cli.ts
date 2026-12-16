// One file with the whole command, for machines that only have Node 24 or newer: node scripts/build-cli.ts
// Put dist/cli in any folder of that machine; add the folder to the PATH. Restoring a copy still needs the repository.
// Its older names are optional: --alias bb --alias tb.
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { build } from 'rolldown';
import { BRAND } from '../packages/core/src/brand.ts';
import { ALIAS, askedAliases } from './launchers.ts';

const { values } = parseArgs({ options: { alias: ALIAS } });
const names = [BRAND.command, ...askedAliases(values.alias)];
const root = join(import.meta.dirname, '..');
const folder = join(root, 'dist', 'cli');
// From zero, so no name of a former build stays with an old program.
rmSync(folder, { recursive: true, force: true });
mkdirSync(folder, { recursive: true });
await build({ input: join(root, 'apps', 'cli', 'src', 'main.ts'), platform: 'node', output: { file: join(folder, `${BRAND.command}.mjs`), format: 'esm', codeSplitting: false } });
for (const name of names) {
  writeFileSync(join(folder, name), `#!/bin/sh\nexec node "$(dirname "$0")/${BRAND.command}.mjs" "$@"\n`);
  chmodSync(join(folder, name), 0o755);
  writeFileSync(join(folder, `${name}.cmd`), `@node "%~dp0${BRAND.command}.mjs" %*\r\n`);
}
console.log(folder);
