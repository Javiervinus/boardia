import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Command } from 'commander';
import { expect, it, vi } from 'vitest';

// Changing the command is one line of brand.ts: with another name there, no text keeps the old ones.
vi.mock('../../../packages/core/src/brand.ts', async (load) => {
  const real = await load<typeof import('../../../packages/core/src/brand.ts')>();
  return { ...real, BRAND: { ...real.BRAND, command: 'nuevo' } };
});
const OLD = /\b(boardia|bb|tb)\b/;

const { createProgram } = await import('../src/program.ts');
const { BRAND } = await import('../../../packages/core/src/brand.ts');
const { es: texts } = await import('../../../packages/core/src/strings/es.ts');
const { es: app } = await import('../../../packages/ui-web/src/strings/es.ts');

it('helps with the name of the command', () => {
  const help = (command: Command): string[] => [command.helpInformation(), ...command.commands.flatMap((one) => help(one as Command))];
  const all = help(createProgram(() => undefined));
  expect(all.length).toBeGreaterThan(50);
  expect(all[0]).toContain('nuevo');
  expect(all.filter((one) => OLD.test(one))).toEqual([]);
});

it('has no name of the command written by hand in its texts', () => {
  expect(BRAND.command).toBe('nuevo');
  expect(Object.values(texts).filter((one) => OLD.test(one))).toEqual([]);
  // Those of the app are read as they are written, because many are functions.
  expect(OLD.test(readFileSync(join(import.meta.dirname, '../../../packages/ui-web/src/strings/es.ts'), 'utf8'))).toBe(false);
  expect(JSON.stringify(app)).not.toMatch(OLD);
  const skill = join(import.meta.dirname, '../../../packages/skill');
  for (const file of readdirSync(skill)) if (file.includes('.template.')) expect(readFileSync(join(skill, file), 'utf8'), file).not.toMatch(OLD);
});
