// Leaves the command in a folder of the PATH: node scripts/install-cli.ts --dir ~/.local/bin
// Its older names are optional: --alias bb --alias tb. Installing again keeps the ones that are already there.
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { BRAND } from '../packages/core/src/brand.ts';
import { ALIAS, install } from './launchers.ts';

try {
  const { values } = parseArgs({ options: { dir: { type: 'string', default: join(homedir(), '.local', 'bin') }, alias: ALIAS } });
  const { written, foreign, ready } = install(resolve(values.dir), join(import.meta.dirname, '..', 'apps', 'cli', 'src', 'main.ts'), values.alias);
  for (const file of foreign) console.error(`${file} es de otro programa: lo dejé como estaba.`);
  if (written.length) console.log(written.join('\n'));
  if (!ready) {
    console.error(`El comando \`${BRAND.command}\` no quedó instalado. Elige otra carpeta con --dir.`);
    process.exitCode = 1;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 2;
}
