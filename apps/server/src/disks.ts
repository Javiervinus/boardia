import { accessSync, constants, existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { BRAND, type BackupDisk } from '@task-board/core';

interface Mount {
  device: string;
  path: string;
}

/** Disks of other people's programs, and the ones that start the machine. */
const SKIP = /^\/(boot|efi|snap|var\/lib\/(docker|containers|snapd))(\/|$)/;

function mounts(): Mount[] {
  if (!existsSync('/proc/mounts')) return [];
  const plain = (text: string) => text.replace(/\\(\d{3})/g, (_, code: string) => String.fromCharCode(Number.parseInt(code, 8)));
  return readFileSync('/proc/mounts', 'utf8').split('\n').flatMap((line) => {
    const [device = '', path = '', type] = line.split(' ');
    return device.startsWith('/dev/') && type !== 'squashfs' ? { device: plain(device), path: plain(path) } : [];
  });
}

/** The physical disks behind a partition. An encrypted or joined volume can have several. */
function disksOf(device: string): string[] {
  try {
    const block = realpathSync(join('/sys/class/block', basename(realpathSync(device))));
    const below = existsSync(join(block, 'slaves')) ? readdirSync(join(block, 'slaves')) : [];
    if (below.length) return below.flatMap((name) => disksOf(`/dev/${name}`));
    return [basename(existsSync(join(block, 'partition')) ? dirname(block) : block)];
  } catch {
    return [];
  }
}

const under = (path: string, folder: string) => `${path}${sep}`.startsWith(folder.endsWith(sep) ? folder : `${folder}${sep}`);

/** Other disks of this machine where the copies can go, the one with most room first. Only Linux says which disk is which. */
export async function otherDisks(data: string): Promise<BackupDisk[]> {
  const all = mounts();
  const home = all.filter((mount) => under(resolve(data), mount.path)).sort((a, b) => b.path.length - a.path.length)[0];
  const own = home ? disksOf(home.device) : [];
  if (!own.length) return [];
  const seen = new Set(own);
  const found: BackupDisk[] = [];
  for (const { device, path } of all) {
    const disks = disksOf(device);
    if (SKIP.test(path) || !disks.length || disks.some((disk) => seen.has(disk))) continue;
    try {
      accessSync(path, constants.W_OK);
    } catch {
      continue;
    }
    for (const disk of disks) seen.add(disk);
    const free = await freeAt(path);
    if (free) found.push({ address: join(path, BRAND.name), name: basename(path), free });
  }
  return found.sort((a, b) => b.free - a.free);
}

/** What is left where a folder is, or will be. Null when nobody knows. */
export async function freeAt(path: string): Promise<number | null> {
  let at = resolve(path);
  while (!existsSync(at) && dirname(at) !== at) at = dirname(at);
  return statfs(at).then(({ bavail, bsize }) => bavail * bsize, () => null);
}
