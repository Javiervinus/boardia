import { newId, UPLOAD_LIMITS, type Attachment, type UploadLimits } from '@task-board/core';
import { useSyncExternalStore } from 'react';

/** A file on its way to the server. The same record draws it in the text, in the note already sent and where it lands. */
export interface Upload {
  id: string;
  file: File;
  kind: Attachment['kind'];
  name: string;
  space: string;
  /** The file as this device has it, to see it before it is up. */
  url: string;
  got: number;
  state: 'wait' | 'on' | 'fail' | 'limit' | 'ok' | 'gone';
  /** It takes long enough to say how it goes. */
  slow: boolean;
  /** Why the server refused it. Without it, the connection was cut. */
  refused?: string;
  max: number;
  done?: Attachment;
  endedAt?: number;
}

const AT_ONCE = 3;
/** Under this it is up before a bar can be read. */
const SMALL = 5e6;
const PATIENCE = 800;

const all = new Map<string, Upload>();
const byAttachment = new Map<string, Upload>();
const requests = new Map<string, XMLHttpRequest>();
const results = new Map<string, { promise: Promise<Attachment | null>; end: (value: Attachment | null) => void }>();
const listeners = new Set<() => void>();
let door = { url: '', token: '' };
let limits: UploadLimits = UPLOAD_LIMITS;

const subscribe = (run: () => void) => (listeners.add(run), () => void listeners.delete(run));
function put(id: string, change: Partial<Upload>): void {
  const next = { ...all.get(id)!, ...change };
  all.set(id, next);
  if (next.done) byAttachment.set(next.done.id, next);
  for (const run of listeners) run();
}

export function configureUploads(next: { url: string; token: string }): void {
  door = next;
}
/** What the server accepts. A file that was waiting for a higher limit starts by itself. */
export function setLimits(next: UploadLimits): void {
  limits = next;
  for (const u of all.values()) if (u.state === 'limit') put(u.id, u.file.size > limits[u.kind] ? { max: limits[u.kind] } : { state: 'wait' });
  pump();
}
export const limitsNow = (): UploadLimits => limits;

const kindOf = (file: File): Attachment['kind'] => (file.type.startsWith('image/') ? 'image' : file.type.startsWith('video/') ? 'video' : file.type === 'text/html' ? 'html' : 'file');

export function startUpload(file: File, space: string, fallback: string): string {
  const id = newId();
  const kind = kindOf(file);
  const big = file.size > limits[kind];
  let end!: (value: Attachment | null) => void;
  results.set(id, { promise: new Promise((ok) => (end = ok)), end });
  all.set(id, { id, file, kind, name: file.name || fallback, space, url: kind === 'image' || kind === 'video' ? URL.createObjectURL(file) : '', got: 0, state: big ? 'limit' : 'wait', slow: big || file.size > SMALL, max: limits[kind] });
  setTimeout(() => ['wait', 'on'].includes(all.get(id)!.state) && put(id, { slow: true }), PATIENCE);
  pump();
  return id;
}

function pump(): void {
  for (const u of all.values()) {
    if (requests.size >= AT_ONCE) return;
    if (u.state === 'wait') run(u);
  }
}

function run({ id, file, name, space }: Upload): void {
  const request = new XMLHttpRequest();
  requests.set(id, request);
  put(id, { state: 'on', got: 0 });
  const close = (change: Partial<Upload>) => {
    requests.delete(id);
    if (all.get(id)!.state === 'gone') return pump();
    put(id, { ...change, endedAt: Date.now() });
    if (change.done) results.get(id)!.end(change.done);
    pump();
  };
  request.upload.onprogress = (event) => put(id, { got: event.loaded });
  request.onerror = request.onabort = () => close({ state: 'fail', slow: true });
  request.onload = () => {
    const answer = read(request.responseText);
    if (request.status < 300 && answer?.id) return close({ state: 'ok', got: file.size, done: answer as Attachment });
    const { code, message, details } = answer?.error ?? {};
    if (code === 'too_large') return close({ state: 'limit', slow: true, max: details?.max ?? limits[all.get(id)!.kind] });
    close({ state: 'fail', slow: true, ...(request.status < 500 && message && { refused: message }) });
  };
  request.open('POST', `${door.url}/api/v1/attachments?${new URLSearchParams({ space, name })}`);
  request.setRequestHeader('authorization', `Bearer ${door.token}`);
  request.setRequestHeader('content-type', 'application/octet-stream');
  request.setRequestHeader('idempotency-key', newId());
  request.send(file);
}
interface Answer {
  id?: string;
  error?: { code?: string; message?: string; details?: { max?: number } };
}
const read = (text: string): Answer | null => {
  try {
    return JSON.parse(text) as Answer;
  } catch {
    return null;
  }
};

export function retryUpload(id: string): void {
  if (all.get(id)?.state !== 'fail') return;
  put(id, { state: 'wait', got: 0 });
  pump();
}
export function dropUpload(id: string): void {
  const u = all.get(id);
  if (!u || u.state === 'ok' || u.state === 'gone') return;
  put(id, { state: 'gone' });
  requests.get(id)?.abort();
  if (u.url) URL.revokeObjectURL(u.url);
  results.get(id)!.end(null);
}

export const uploadOf = (id: string | null): Upload | undefined => (id ? (all.get(id) ?? byAttachment.get(id)) : undefined);
export const useUpload = (id: string | null): Upload | undefined => useSyncExternalStore(subscribe, () => uploadOf(id));
/** Runs on every change of one file, until it answers false. */
export function watchUpload(id: string, run: (u: Upload) => boolean): void {
  const look = () => void (run(all.get(id)!) || listeners.delete(look));
  listeners.add(look);
  look();
}
/** Null when he removed it. */
export const uploaded = (id: string): Promise<Attachment | null> => results.get(id)?.promise ?? Promise.resolve(null);

// A note can be sent with files still on their way: until they are up, its text points to these records.

const PENDING = /!\[((?:\\.|[^\]\\])*)\]\(attachment:([0-9a-f-]{36})\)/g;
const waitingIn = (body: string): Upload[] => [...body.matchAll(PENDING)].flatMap((m) => all.get(m[2]!) ?? []);

/** How a file is written in a text. */
export const fileText = ({ id, kind, name }: Attachment, alt = ''): string => (kind === 'file' ? `[${name.replace(/[\\[\]*_`<~]/g, '\\$&')}](attachment:${id})` : `![${alt}](attachment:${id})`);

/** The text with the final address of each file. What was removed leaves no trace. */
export const withFiles = (body: string): string =>
  body
    .replace(PENDING, (whole, alt: string, id: string) => {
      const u = all.get(id);
      if (!u) return whole;
      if (u.state === 'gone') return '';
      if (!u.done) return whole;
      return fileText(u.done, alt);
    })
    .trim();

export const unfinished = (body: string): boolean => waitingIn(body).some((u) => u.state !== 'ok' && u.state !== 'gone');
/** Waits for every file of the text, for as long as it takes. */
export async function settled(body: string): Promise<string> {
  await Promise.all(waitingIn(body).map((u) => uploaded(u.id)));
  return withFiles(body);
}
/** How the files of a text go, as one string so React can compare it. */
export const useProgress = (body: string): '' | 'stuck' | `${number}` =>
  useSyncExternalStore(subscribe, () => {
    const left: Upload[] = waitingIn(body).filter((u) => u.state !== 'ok' && u.state !== 'gone');
    return !left.length ? '' : left.some((u) => u.state === 'fail' || u.state === 'limit') ? 'stuck' : (`${left.length}` as const);
  });

addEventListener('beforeunload', (event) => {
  if ([...all.values()].some((u) => u.state === 'on' || u.state === 'wait')) event.preventDefault();
});

