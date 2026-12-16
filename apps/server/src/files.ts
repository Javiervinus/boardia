import { createHmac, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { BoardError, dressFrame, FRAME_CSP, type Attachment, type FrameMode, type FrameTheme } from '@task-board/core';
import { parseRange, streamBlob } from './blobs.ts';
import type { DataFolder } from './config.ts';

/**
 * Images, videos and frames are asked by the page itself, which cannot send the key. They use a
 * link that expires and that only serves that file in that mode.
 */
export interface FileLink {
  id: string;
  expires: number;
  mode: FrameMode;
  theme: FrameTheme;
}

const MINUTE = 60_000;
const lifetime = (kind: Attachment['kind']) => (kind === 'video' ? 360 * MINUTE : 15 * MINUTE);
const sign = (key: string, link: FileLink) => createHmac('sha256', key).update(`${link.id}.${link.expires}.${link.mode}.${link.theme}`).digest('base64url');

export function signedPath(key: string, file: Attachment, mode: FrameMode, theme: FrameTheme): { id: string; path: string; expires_at: string } {
  const life = lifetime(file.kind);
  // Rounded, so the same picture keeps its address for a while and the browser can reuse it.
  const expires = (Math.ceil(Date.now() / life) + 1) * life;
  const link = { id: file.id, expires, mode, theme };
  return { id: file.id, path: `/files/${file.id}?e=${expires}&m=${mode}&t=${theme}&s=${sign(key, link)}`, expires_at: new Date(expires).toISOString() };
}

export function checkLink(key: string, id: string, query: Record<string, string>): FileLink {
  const link: FileLink = { id, expires: Number(query.e), mode: query.m === 'run' ? 'run' : 'rest', theme: query.t === 'dark' ? 'dark' : 'light' };
  const given = Buffer.from(query.s ?? '');
  const right = Buffer.from(sign(key, link));
  if (given.length !== right.length || !timingSafeEqual(given, right) || !(link.expires > Date.now())) throw new BoardError('link_invalid');
  return link;
}

export async function deliver(folder: DataFolder, file: Attachment, range: string | undefined, link: FileLink | null, save = false): Promise<Response> {
  const headers: Record<string, string> = {
    'content-security-policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'",
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'cross-origin-resource-policy': 'cross-origin',
    'cache-control': link ? `private, max-age=${Math.max(0, Math.floor((link.expires - Date.now()) / 1000))}` : 'no-store',
    'content-type': file.mime,
  };
  if (file.kind === 'html' && link && !save) {
    headers['content-type'] = 'text/html; charset=utf-8';
    headers['content-security-policy'] = FRAME_CSP[link.mode];
    return new Response(dressFrame(await readFile(folder.blob(file.sha256), 'utf8'), link.mode, link.theme), { headers });
  }
  if (save || file.kind === 'file' || file.kind === 'html') {
    headers['content-type'] = 'application/octet-stream';
    headers['content-disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`;
  }
  headers['accept-ranges'] = 'bytes';
  const part = parseRange(range, file.size);
  headers['content-length'] = String(part ? part.end - part.start + 1 : file.size);
  if (part) headers['content-range'] = `bytes ${part.start}-${part.end}/${file.size}`;
  return new Response(streamBlob(folder, file.sha256, part), { status: part ? 206 : 200, headers });
}
