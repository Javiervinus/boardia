import type { ApiClient, Attachment } from '@task-board/core';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { s } from './strings/index.ts';
import { uploadOf } from './uploads.ts';

export interface FileLink {
  file: Attachment;
  url: string;
  expires: number;
}

/** Attachments are painted through short signed links. Ids asked at the same time travel in one request. */
const links = new Map<string, Promise<FileLink>>();
let waiting: { id: string; ok: (link: FileLink) => void; fail: (error: unknown) => void }[] = [];
let client: ApiClient | null = null;
let base = '';
/** Changes with the server, so what was drawn with the last one asks again. */
let round = 0;
const drawn = new Set<() => void>();

export function configureFiles(next: ApiClient, url: string): void {
  client = next;
  base = url;
  links.clear();
  round++;
  for (const again of drawn) again();
  // The picture of the last time is drawn before the app knows its server: what it asked waits for it.
  if (waiting.length) setTimeout(() => void ask());
}

/** Where the server answers, for addresses it gives as a path. */
export const serverBase = (): string => base;

export const theme = (): 'light' | 'dark' => (document.documentElement.dataset.theme as 'light' | 'dark' | undefined) ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');

const linkOf = (link: { attachment: Attachment; path: string; expires_at: string }): FileLink => ({ file: link.attachment, url: base + link.path, expires: Date.parse(link.expires_at) });

async function ask(): Promise<void> {
  const api = client;
  if (!api || !waiting.length) return;
  const batch = waiting.splice(0, 200);
  if (waiting.length) void ask();
  try {
    const signed = await api.signLinks({ items: batch.map(({ id }) => ({ id, theme: theme() })) });
    signed.forEach((link, i) => batch[i]!.ok(linkOf(link)));
  } catch {
    // One bad id must not hide the others.
    if (batch.length === 1) batch[0]!.fail(new Error('missing'));
    else for (const { id, ok, fail } of batch) api.signLinks({ items: [{ id, theme: theme() }] }).then(([link]) => ok(linkOf(link!)), fail);
  }
}

export async function fileLink(id: string): Promise<FileLink> {
  const known = links.get(id);
  if (known) {
    const link = await known;
    if (link.expires - Date.now() > 60_000) return link;
  }
  const next = new Promise<FileLink>((ok, fail) => {
    waiting.push({ id, ok, fail });
    if (waiting.length === 1) setTimeout(() => void ask());
  });
  next.catch(() => links.delete(id));
  links.set(id, next);
  return next;
}

/** What this device just uploaded is drawn from its own copy, without a flash. */
const local = (id: string | null): FileLink | null => {
  const u = uploadOf(id);
  return u?.done && u.url ? { file: u.done, url: u.url, expires: Number.POSITIVE_INFINITY } : null;
};

const watchRound = (again: () => void) => {
  drawn.add(again);
  return () => void drawn.delete(again);
};

export function useFile(id: string | null): FileLink | 'missing' | null {
  const mine = local(id);
  const [state, set] = useState<{ id: string; link: FileLink | 'missing' } | null>(null);
  const now = useSyncExternalStore(watchRound, () => round);
  useEffect(() => {
    if (!id || mine) return;
    let alive = true;
    fileLink(id).then(
      (link) => alive && set({ id, link }),
      () => alive && set({ id, link: 'missing' }),
    );
    return () => void (alive = false);
  }, [id, !mine, now]);
  return mine ?? (state && state.id === id ? state.link : null);
}

export const attachmentId = (url: string): string | null => (url.startsWith('attachment:') ? url.slice('attachment:'.length).toLowerCase() : null);

/** The same file, to save it and not to see it. */
export const downloadUrl = async (id: string): Promise<string> => `${(await fileLink(id)).url}&d=1`;

const number = new Intl.NumberFormat('es', { maximumFractionDigits: 1 });
export const sizeText = (bytes: number): string => {
  const [n, unit]: [number, string] = bytes >= 1e9 ? [bytes / 1e9, 'GB'] : bytes >= 1e6 ? [bytes / 1e6, 'MB'] : [Math.max(1, Math.round(bytes / 1e3)), 'KB'];
  return `${number.format(n >= 100 ? Math.round(n) : n)}\u00a0${unit}`;
};

/** «1,2 de 3,2 GB». The unit is said once when it is the same. */
export function progressText(done: number, total: number): string {
  const unit = /\s\S+$/;
  const [got, all] = [sizeText(done), sizeText(total)];
  return s.copies.progress(unit.exec(got)?.[0] === unit.exec(all)?.[0] ? got.replace(unit, '') : got, all);
}
