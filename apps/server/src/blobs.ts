import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { BoardError, newId, validateFrame, type UploadLimits } from '@task-board/core';
import type { DataFolder } from './config.ts';
import { imageSize, sniff, type Media } from './media.ts';

const HEAD = 4096;

export interface ReceivedFile extends Media {
  sha256: string;
  size: number;
  width: number | null;
  height: number | null;
  hasScripts: boolean;
}

/** Saves a file by its hash, so the same photo takes space once. It never holds a video in memory. */
export async function receive(folder: DataFolder, body: ReadableStream<Uint8Array>, options: { name: string; logo: boolean; limits: UploadLimits }): Promise<ReceivedFile> {
  const temporary = join(folder.tmp, newId());
  const file = await open(temporary, 'wx', 0o600);
  const hash = createHash('sha256');
  let size = 0;
  let head = Buffer.alloc(0);
  let media: Media | null = null;

  const check = () => {
    media ??= sniff(Buffer.concat([head, Buffer.alloc(Math.max(0, 32 - head.length))]), options.name);
    if (options.logo && media.kind !== 'image') throw new BoardError('not_an_image');
    const kind = options.logo ? 'logo' : media.kind;
    const max = options.limits[kind];
    if (size > max) throw new BoardError('too_large', { kind, max: Math.round(max / 1e6) }, { max });
  };

  try {
    for await (const part of Readable.fromWeb(body as never) as AsyncIterable<Uint8Array>) {
      if (head.length < HEAD) head = Buffer.concat([head, part.subarray(0, HEAD - head.length)]);
      size += part.length;
      if (head.length === HEAD) check();
      hash.update(part);
      await file.write(part);
    }
    if (!size) throw new BoardError('empty_file');
    check();
    await file.sync();
    await file.close();

    const { kind, mime } = media!;
    let hasScripts = false;
    if (kind === 'html') hasScripts = validateFrame(utf8(await readFile(temporary))).hasScripts;
    const shape = kind === 'image' ? imageSize(await start(temporary, 512 * 1024), mime) : null;
    const sha256 = hash.digest('hex');
    const target = folder.blob(sha256);
    if (existsSync(target)) await rm(temporary);
    else {
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      await rename(temporary, target);
    }
    return { kind, mime, sha256, size, width: shape?.width ?? null, height: shape?.height ?? null, hasScripts };
  } catch (error) {
    await file.close().catch(() => {});
    await rm(temporary, { force: true });
    throw error;
  }
}

function utf8(bytes: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new BoardError('frame_rejected', { line: 1, reason: 'UTF-8' });
  }
}

async function start(path: string, length: number): Promise<Buffer> {
  const file = await open(path);
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(length), 0, length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

export interface ByteRange {
  start: number;
  end: number;
}

/** One range, as video players ask for it. Several at once get the whole file, which the standard allows. */
export function parseRange(header: string | undefined, size: number): ByteRange | null {
  const found = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? '');
  if (!found || (!found[1] && !found[2])) return null;
  const from = found[1] ? Number(found[1]) : Math.max(0, size - Number(found[2]));
  const to = found[1] && found[2] ? Math.min(Number(found[2]), size - 1) : size - 1;
  if (from > to || from >= size) throw new BoardError('range_invalid', {}, { size });
  return { start: from, end: to };
}

export const streamBlob = (folder: DataFolder, sha256: string, range?: ByteRange | null): ReadableStream =>
  Readable.toWeb(createReadStream(folder.blob(sha256), range ?? {})) as ReadableStream;
