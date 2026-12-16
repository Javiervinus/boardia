import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { openDestination, readAddress } from '../src/destinations.ts';

// The real `sftp` program talks to the real server program, without the network in the middle.
const SERVER = ['/usr/lib/openssh/sftp-server', '/usr/libexec/sftp-server', '/usr/libexec/openssh/sftp-server'].find(existsSync);
const CLIENT = '/usr/bin/sftp';
const PATH = process.env.PATH;
let folder: string;

beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), 'task-board-sftp-'));
  mkdirSync(join(folder, 'bin'));
  mkdirSync(join(folder, 'remote'));
  writeFileSync(join(folder, 'bin', 'sftp'), `#!/bin/sh\nprintf '%s\\n' "$@" > '${folder}/arguments'\nexec ${CLIENT} -q -D ${SERVER} -b -\n`);
  chmodSync(join(folder, 'bin', 'sftp'), 0o755);
  process.env.PATH = `${join(folder, 'bin')}:${PATH}`;
});
afterAll(() => {
  process.env.PATH = PATH;
  rmSync(folder, { recursive: true, force: true });
});

it.skipIf(!SERVER || !existsSync(CLIENT))('stores, lists, replaces, returns and removes files on a server', async () => {
  const place = openDestination(`sftp://copias@example.com:2222${folder}/remote/mis%20copias/tablero`, { sshConfig: '/x/ssh' });
  expect(await place.list()).toEqual(new Map());
  const local = (name: string, text: string) => {
    writeFileSync(join(folder, name), text);
    return join(folder, name);
  };
  const sent: string[] = [];
  await place.put([{ file: local('un archivo [1]', 'uno'), name: 'board.json' }, { file: local('b', 'cuatro'), name: 'daily/2030-01-01.json' }, { file: local('c', 'x'), name: 'blobs/ab.age' }], ({ name }) => sent.push(name));
  expect(sent).toEqual(['board.json', 'daily/2030-01-01.json', 'blobs/ab.age']);
  await place.put([{ file: local('d', 'nuevo'), name: 'board.json' }]);
  expect(await place.list()).toEqual(new Map([['board.json', 5], ['daily/2030-01-01.json', 6], ['blobs/ab.age', 1]]));
  await place.get([{ file: join(folder, 'vuelta'), name: 'board.json' }]);
  expect(readFileSync(join(folder, 'vuelta'), 'utf8')).toBe('nuevo');
  await place.remove(['blobs/ab.age', 'blobs/no-existe']);
  expect(readdirSync(join(folder, 'remote', 'mis copias', 'tablero', 'blobs'))).toEqual([]);
  await expect(place.get([{ file: join(folder, 'nada'), name: 'nada' }])).rejects.toMatchObject({ code: 'backup_unreachable' });
  expect(readFileSync(join(folder, 'arguments'), 'utf8').split('\n')).toEqual(expect.arrayContaining(['-F', '/x/ssh', '-P', '2222', '-oBatchMode=yes', 'copias@example.com']));
});

it('understands what people write', () => {
  expect(readAddress('ana@casa:/mis copias')).toBe('sftp://ana@casa/mis%20copias');
  expect(readAddress('casa:copias')).toBe('sftp://casa/~/copias');
  expect(readAddress('casa:~/copias')).toBe('sftp://casa/~/copias');
  expect(readAddress('sftp://ana@casa:22/x')).toBe('sftp://ana@casa:22/x');
  expect(readAddress('~/copias')).toBe(join(homedir(), 'copias'));
  for (const bad of ['copias', 'sftp://', 'ana@casa']) expect(() => readAddress(bad)).toThrow(expect.objectContaining({ code: 'backup_address' }));
});

it('says that a server does not answer', async () => {
  process.env.PATH = PATH;
  await expect(openDestination('sftp://127.0.0.1:1/x', { seconds: 2 }).list()).rejects.toMatchObject({ code: 'backup_silent' });
  process.env.PATH = `${join(folder, 'bin')}:${PATH}`;
});

it('refuses an address that would be read as an option', () => {
  expect(() => openDestination('sftp://-oProxyCommand=x@example.com/x')).toThrow();
});
