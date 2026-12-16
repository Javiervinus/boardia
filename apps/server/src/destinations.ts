import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, open, readdir, rename, rm, stat } from 'node:fs/promises';
import { homedir, hostname } from 'node:os';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { BoardError } from '@task-board/core';

/**
 * Where the copies go. It only stores finished, encrypted files with simple names, so another kind
 * of place (S3, for example) is one more class here and nothing else.
 */
export interface Destination {
  /** Every stored file with its size, as `daily/x` or `blobs/x`. */
  list(): Promise<Map<string, number>>;
  /** Each file appears whole or does not appear. */
  put(files: Transfer[], sent?: (file: Transfer) => void): Promise<void>;
  get(files: Transfer[]): Promise<void>;
  remove(names: string[]): Promise<void>;
}

export interface Transfer {
  /** Path on this machine. */
  file: string;
  name: string;
}

const FOLDERS = ['', 'daily/', 'blobs/'];

/** A folder, or `sftp://user@host:port/path`. With `/~/path` it starts at the home of that user. `seconds`: how long a server may take to answer. */
export function openDestination(address: string, options: { sshConfig?: string | undefined; seconds?: number } = {}): Destination {
  return address.startsWith('sftp://') ? new SftpDestination(new URL(address), options.sshConfig, options.seconds ?? 20) : new FolderDestination(resolve(address));
}

/** People write `ana@server:/copies`, as in `scp`. One letter before the colon is a disk of Windows. */
export function readAddress(text: string): string {
  const [, host, path] = /^((?:[^\s@/:]+@)?[^\s@/:]{2,}):(?!\/\/)(.+)$/.exec(text) ?? [];
  const address = host && path ? `sftp://${host}${path.startsWith('/') ? '' : '/~/'}${encodeURI(path.replace(/^~\//, '')).replace(/[?#]/g, encodeURIComponent)}` : text.replace(/^~(?=[/\\])/, homedir());
  if (address.startsWith('sftp://') ? !URL.canParse(address) || !new URL(address).hostname : !isAbsolute(address)) throw new BoardError('backup_address');
  return address;
}

/** What went wrong, for a person. */
function folderError(error: unknown): unknown {
  const { code } = error as NodeJS.ErrnoException;
  if (code === 'ENOSPC' || code === 'EDQUOT') return new BoardError('backup_no_space');
  return code && ['EACCES', 'EPERM', 'EROFS', 'ENOENT', 'ENOTDIR', 'EIO', 'ENODEV'].includes(code) ? new BoardError('backup_folder') : error;
}
function serverError(said: string): BoardError {
  const what = said.trim().split('\n').filter((line) => !/^connection closed/i.test(line)).at(-1)?.trim() || 'sftp';
  if (/timed? ?out|refused|no route|resolve hostname|not known|unreachable|banner exchange/i.test(what)) return new BoardError('backup_silent');
  if (/permission denied \(|host key|too many authentication/i.test(what)) return new BoardError('backup_denied', { machine: hostname() });
  if (/permission denied|no such file or directory|read-only/i.test(what)) return new BoardError('backup_folder');
  return /no space/i.test(what) ? new BoardError('backup_no_space') : new BoardError('backup_unreachable', { what });
}

/** How a person would name it: the server, or the folder. */
export const placeName = (address: string): string => (address.startsWith('sftp://') && URL.canParse(address) ? new URL(address).hostname : address);

export const isInside = (path: string, folder: string): boolean => !path.startsWith('sftp://') && `${resolve(path)}${sep}`.startsWith(`${resolve(folder)}${sep}`);

/** Another disk, or a folder that iCloud, Dropbox or a similar program keeps in sync. */
class FolderDestination implements Destination {
  readonly #root: string;
  constructor(root: string) {
    this.#root = root;
  }
  async list() {
    const found = new Map<string, number>();
    for (const folder of FOLDERS) {
      const path = join(this.#root, folder);
      if (!existsSync(path)) continue;
      for (const entry of await readdir(path, { withFileTypes: true })) if (entry.isFile()) found.set(`${folder}${entry.name}`, (await stat(join(path, entry.name))).size);
    }
    return found;
  }
  async put(files: Transfer[], sent?: (file: Transfer) => void) {
    for (const transfer of files) {
      const target = join(this.#root, transfer.name);
      try {
        await mkdir(dirname(target), { recursive: true, mode: 0o700 });
        await copyFile(transfer.file, `${target}.partial`);
        const written = await open(`${target}.partial`, 'r+');
        await written.sync();
        await written.close();
        await rename(`${target}.partial`, target);
      } catch (error) {
        await rm(`${target}.partial`, { force: true }).catch(() => {});
        throw folderError(error);
      }
      sent?.(transfer);
    }
  }
  async get(files: Transfer[]) {
    for (const { file, name } of files) await copyFile(join(this.#root, name), file);
  }
  async remove(names: string[]) {
    for (const name of names) await rm(join(this.#root, name), { force: true });
  }
}

/** Inside quotes, `sftp` already takes `*`, `?` and `[` as plain letters. */
const quote = (path: string) => `"${path.replaceAll('\\', '/').replaceAll('"', '\\"')}"`;

/** Any server with SSH, through the `sftp` program of the system: its keys and its known hosts are the usual ones. */
class SftpDestination implements Destination {
  readonly #arguments: string[];
  readonly #enter: string[] = [];

  constructor(address: URL, sshConfig: string | undefined, seconds: number) {
    const host = `${address.username ? `${decodeURIComponent(address.username)}@` : ''}${address.hostname}`;
    // A name that starts with a dash would be read as an option.
    if (!address.hostname || host.startsWith('-')) throw new BoardError('backup_unreachable', { what: address.host });
    this.#arguments = [...(sshConfig ? ['-F', sshConfig] : []), ...(address.port ? ['-P', address.port] : []), '-oLogLevel=ERROR', '-oBatchMode=yes', `-oConnectTimeout=${seconds}`, '-oServerAliveInterval=15', '-b', '-', host];
    const path = decodeURIComponent(address.pathname).replace(/^\/~\/?/, '');
    if (/[\r\n]/.test(path)) throw new BoardError('backup_unreachable', { what: address.host });
    if (path.startsWith('/')) this.#enter.push('cd /');
    for (const folder of path.split('/').filter(Boolean)) this.#enter.push(`-mkdir ${quote(folder)}`, `cd ${quote(folder)}`);
  }

  #run(commands: string[], heard?: (line: string) => void): Promise<string> {
    return new Promise((done, fail) => {
      const child = spawn('sftp', this.#arguments, { stdio: ['pipe', 'pipe', 'pipe'] });
      let output = '';
      let problem = '';
      child.stdout.setEncoding('utf8').on('data', (text: string) => (output += text));
      if (heard) createInterface({ input: child.stdout }).on('line', heard);
      child.stderr.setEncoding('utf8').on('data', (text: string) => (problem += text));
      const refuse = (what: string) => fail(serverError(what));
      // Windows and some machines have no sftp: there the copies go to a folder.
      child.on('error', (error: NodeJS.ErrnoException) => (error.code === 'ENOENT' ? fail(new BoardError('backup_no_sftp')) : refuse(error.message)));
      child.on('close', (code) => (code === 0 ? done(output) : refuse(problem || `sftp ${code}`)));
      child.stdin.on('error', () => {});
      child.stdin.end(`${[...this.#enter, ...commands].join('\n')}\n`);
    });
  }

  async list() {
    const found = new Map<string, number>();
    const output = await this.#run(FOLDERS.filter(Boolean).flatMap((folder) => [`-mkdir ${folder.slice(0, -1)}`]).concat(FOLDERS.map((folder) => `ls -l ${folder}`)));
    let folder = '';
    // `-rw-------  ? user group  123 Dec  8 16:30 daily/x`: what comes before the size changes between versions.
    for (const line of output.split('\n')) {
      const command = /^sftp> ls -l ?(.*)$/.exec(line);
      if (command) folder = command[1]!;
      const file = /^-.*\s(\d+)\s+\S+\s+\d+\s+[\d:]+\s+(?:\S*\/)?([^\s/]+)$/.exec(line.trim());
      if (file) found.set(`${folder}${file[2]}`, Number(file[1]));
    }
    return found;
  }
  async put(files: Transfer[], sent?: (file: Transfer) => void) {
    if (!files.length) return;
    // The program repeats each order when it gets to it, and the second one of a file comes after it was sent.
    const waiting = [...files];
    await this.#run(['-mkdir daily', '-mkdir blobs', ...files.flatMap(({ file, name }) => [`put ${quote(file)} ${quote(`${name}.partial`)}`, `rename ${quote(`${name}.partial`)} ${quote(name)}`])], (line) => line.startsWith('sftp> rename ') && sent?.(waiting.shift()!));
  }
  async get(files: Transfer[]) {
    if (files.length) await this.#run(files.map(({ file, name }) => `get ${quote(name)} ${quote(file)}`));
  }
  async remove(names: string[]) {
    if (names.length) await this.#run(names.map((name) => `-rm ${quote(name)}`));
  }
}
