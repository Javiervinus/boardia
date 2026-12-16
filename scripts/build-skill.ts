// Writes the skill with the current product name and command: node scripts/build-skill.ts [--dir <folder>]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { BRAND } from '../packages/core/src/brand.ts';

const root = join(import.meta.dirname, '..');
const { values } = parseArgs({ options: { dir: { type: 'string' } } });
const target = resolve(values.dir ?? join(root, 'dist', 'skill', BRAND.skill));
mkdirSync(target, { recursive: true });
for (const [template, file] of [['SKILL.template.md', 'SKILL.md'], ['claude-code-hooks.template.json', 'claude-code-hooks.json']] as const) {
  const text = readFileSync(join(root, 'packages', 'skill', template), 'utf8');
  writeFileSync(join(target, file), text.replaceAll('{{name}}', BRAND.name).replaceAll('{{cmd}}', BRAND.command).replaceAll('{{skill}}', BRAND.skill));
}
console.log(target);
