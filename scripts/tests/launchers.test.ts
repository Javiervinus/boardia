import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { BRAND } from '../../packages/core/src/brand.ts';
import { askedAliases, install } from '../launchers.ts';

const BABASHKA = '#!/bin/sh\necho babashka\n';
/** The command before and after it changes its name. */
const BEFORE = { command: 'bb', aliases: ['bb', 'tb'] };
const AFTER = { command: 'nuevo', aliases: ['bb', 'tb'] };
let folder: string;
let dir: string;
let main: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'task-board-install-'));
  dir = join(folder, 'bin');
  main = join(folder, "it's main.mjs");
  writeFileSync(main, 'console.log(process.argv.slice(2).join())\n');
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const there = () => readdirSync(dir).sort();
const put = (name: string, text: string) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), text);
};
const text = (name: string) => readFileSync(join(dir, name), 'utf8');

it('installs only the command for somebody new', () => {
  expect(install(dir, main, [], BEFORE, false)).toMatchObject({ foreign: [], ready: true });
  expect(there()).toEqual(['bb']);
  expect(execFileSync(join(dir, 'bb'), ['a', 'b c'], { encoding: 'utf8' })).toBe('a,b c\n');
});

it('adds the aliases that are asked for, and keeps them in the next installs', () => {
  install(dir, main, ['tb'], BEFORE, false);
  expect(there()).toEqual(['bb', 'tb']);
  // The kept ones open the new program too.
  const moved = join(folder, 'moved.mjs');
  writeFileSync(moved, 'console.log("moved")\n');
  install(dir, moved, [], BEFORE, false);
  for (const name of ['bb', 'tb']) expect(execFileSync(join(dir, name), { encoding: 'utf8' })).toBe('moved\n');
});

it('keeps the former command as an alias when the name changes', () => {
  install(dir, main, ['tb'], BEFORE, false);
  expect(install(dir, main, [], AFTER, false).ready).toBe(true);
  expect(there()).toEqual(['bb', 'nuevo', 'tb']);
});

it('does not bring the former names to somebody new when the name changes', () => {
  install(dir, main, [], AFTER, false);
  expect(there()).toEqual(['nuevo']);
});

it('never touches a program of somebody else, and goes on', () => {
  put('bb', BABASHKA);
  expect(install(dir, main, ['bb', 'tb'], AFTER, false)).toEqual({ written: [join(dir, 'nuevo'), join(dir, 'tb')], foreign: [join(dir, 'bb')], ready: true });
  expect(text('bb')).toBe(BABASHKA);
  // Without asking for it there is nothing to say.
  expect(install(dir, main, [], AFTER, false).foreign).toEqual([]);
});

it('says when the command itself could not be installed', () => {
  put('bb', BABASHKA);
  expect(install(dir, main, ['tb'], BEFORE, false)).toMatchObject({ written: [join(dir, 'tb')], foreign: [join(dir, 'bb')], ready: false });
  expect(text('bb')).toBe(BABASHKA);
});

it('leaves folders and links of somebody else as they were', () => {
  mkdirSync(join(dir, 'tb'), { recursive: true });
  symlinkSync(join(folder, 'gone'), join(dir, 'bb'));
  expect(install(dir, main, ['bb', 'tb'], AFTER, false).foreign).toEqual([join(dir, 'bb'), join(dir, 'tb')]);
  expect(existsSync(join(folder, 'gone'))).toBe(false);
});

it('writes the files of Windows', () => {
  put('bb.cmd', '@echo babashka\r\n');
  expect(install(dir, main, ['bb', 'tb'], AFTER, true)).toMatchObject({ foreign: [join(dir, 'bb.cmd')], ready: true });
  expect(there()).toEqual(['bb.cmd', 'nuevo.cmd', 'tb.cmd']);
  expect(text('nuevo.cmd')).toContain(`"${main}" %*\r\n`);
});

it('knows its aliases', () => {
  expect(askedAliases(['tb', 'bb', 'tb'], BEFORE)).toEqual(['tb']);
  expect(askedAliases(['tb', 'bb'], AFTER)).toEqual(['bb', 'tb']);
  expect(() => askedAliases(['otro'], AFTER)).toThrow('«otro» no es un alias');
});

it('installs from the script, and tells what it left alone', () => {
  const script = (...args: string[]) => spawnSync(process.execPath, [join(import.meta.dirname, '..', 'install-cli.ts'), '--dir', dir, ...args], { encoding: 'utf8' });
  expect(script()).toMatchObject({ status: 0, stdout: `${join(dir, BRAND.command)}\n`, stderr: '' });
  expect(execFileSync(join(dir, BRAND.command), ['--help'], { encoding: 'utf8' })).toContain(BRAND.name);
  expect(script('--alias', 'otro').status).toBe(2);
  put(BRAND.command, BABASHKA);
  expect(script()).toMatchObject({ status: 1, stderr: expect.stringContaining('es de otro programa') });
  expect(text(BRAND.command)).toBe(BABASHKA);
});
