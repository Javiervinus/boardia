import { ApiError, canonicalMarkdown, mergeKeeping, newId, type ActorRef, type BoardDocument } from '@task-board/core';
import { useCallback, useEffect, useReducer, useSyncExternalStore, type RefObject } from 'react';
import type { Held } from './editor/Clash.tsx';
import type { EditorHandle } from './editor/MarkdownEditor.tsx';
import { taskOf } from './derive.ts';
import { S } from './store.ts';
import { s } from './strings/index.ts';
import { api, details, failed, say, send, toast, wait } from './sync.ts';
import { fileText, retryUpload, uploaded, watchUpload } from './uploads.ts';

/** Times of the silent saving, counted from the last key. The editor hands over what he wrote after 180 ms. */
const SAY = 320;
const SAVE = 820;
const AT_MOST = 5000;
const RETRY = 2000;

export type Saving = null | 'saving' | 'ok' | 'bad';
/** One per text, while the app is open: closing a card does not lose what was on its way. */
interface Writer {
  /** What the server has. */
  now: BoardDocument;
  /** What he sees. */
  text: string;
  /** Newer, from the server, still not joined. */
  fresh: BoardDocument | null;
  status: Saving;
  /** When he wrote the first thing that has not been sent. */
  since: number;
  due: boolean;
  running: boolean;
  refused: string | null;
  timers: ReturnType<typeof setTimeout>[];
  fade: ReturnType<typeof setTimeout> | undefined;
  editor: RefObject<EditorHandle | null> | null;
  openedAt: string;
  clashes: Held[];
  /** Who changed it while he had it open. */
  unread: string | null;
  listeners: Set<() => void>;
  tick: number;
  session: string;
  savedAt: number;
}
const writers = new Map<string, Writer>();
/** What he writes in one sitting is one version. */
const REST = 30 * 60_000;

const tell = (w: Writer, change: Partial<Writer> = {}) => {
  Object.assign(w, change);
  w.tick++;
  for (const run of w.listeners) run();
};
const dirty = (w: Writer) => w.text !== w.now.body;
const canonical = (text: string) => {
  try {
    return canonicalMarkdown(text).body;
  } catch {
    return text;
  }
};
const status = (w: Writer, next: Saving) => {
  clearTimeout(w.fade);
  if (next === 'ok') w.fade = setTimeout(() => tell(w, { status: null }), 2000);
  if (w.status !== next) tell(w, { status: next });
};

function plan(w: Writer, quiet = SAVE): void {
  for (const timer of w.timers) clearTimeout(timer);
  w.since ||= Date.now();
  const save = Math.max(0, Math.min(quiet, w.since + AT_MOST - Date.now()));
  w.timers = [setTimeout(() => w.status === 'bad' || !dirty(w) || status(w, 'saving'), Math.min(SAY, save)), setTimeout(() => void pump(Object.assign(w, { due: true })), save)];
}

/** Joins what others wrote with what he has on screen. In the same paragraph his stays and the other one waits below. */
async function absorb(w: Writer, base: string, fresh: BoardDocument, by: ActorRef): Promise<void> {
  while (w.editor?.current?.composing()) await wait(150);
  const editor = w.editor?.current ?? null;
  const mine = editor?.read() ?? w.text;
  const joined = mergeKeeping(base, mine, fresh.body);
  const body = joined.clashes.length || joined.body !== fresh.body ? canonical(joined.body) : fresh.body;
  const other = by.id !== S.me?.id;
  const who = other ? by.name : '';
  const clashes = joined.clashes.map((c): Held => ({ id: newId(), who, line: c.line, base: c.base, mine: c.mine, theirs: c.theirs }));
  const seen = !!editor && other && fresh.updated_at > w.openedAt && body !== mine;
  w.now = fresh;
  w.text = body;
  if (!editor?.receive(body, { who, show: seen, flag: seen && document.visibilityState === 'visible', clashes })) w.clashes = [...w.clashes, ...clashes];
  if (clashes.length) say(s.clash.said(who));
  else if (seen) say(s.save.changed(who));
  tell(w, seen || (clashes.length && other) ? { unread: who } : {});
}

/** One thing at a time: what arrived, then what he wrote. */
async function pump(w: Writer): Promise<void> {
  if (w.running) return;
  w.running = true;
  try {
    for (;;) {
      if (w.fresh) {
        const fresh = w.fresh;
        w.fresh = null;
        if (fresh.version > w.now.version) await absorb(w, w.now.body, fresh, fresh.updated_by);
        if (dirty(w) && !w.due) plan(w);
      } else if (w.due && dirty(w)) {
        w.due = false;
        w.since = 0;
        await save(w);
      } else break;
    }
  } finally {
    w.due = false;
    w.running = false;
  }
}

async function save(w: Writer): Promise<void> {
  const sent = w.text;
  if (w.savedAt && Date.now() - w.savedAt > REST) w.session = newId();
  w.savedAt = Date.now();
  if (w.status !== 'bad') status(w, 'saving');
  try {
    const saved = await send('saveDocument', w.now.id, { base_version: w.now.version, body: sent, session: w.session });
    w.refused = null;
    if (saved.body === sent) w.now = saved;
    else {
      const last = (await api().versions(w.now.id).catch(() => [])).find((v) => v.state === 'saved' && v.author.id !== S.me?.id);
      await absorb(w, sent, saved, last?.author ?? saved.updated_by);
    }
    if (dirty(w)) plan(w);
    else status(w, 'ok');
  } catch (error) {
    if (error instanceof ApiError && error.code === 'version_conflict') {
      const fresh = await api().document(w.now.id).catch(() => null);
      if (fresh) {
        await absorb(w, w.now.body, fresh, fresh.updated_by);
        if (!dirty(w)) return status(w, 'ok');
        w.due = true;
        return;
      }
    }
    // His text stays on screen and goes out as soon as it can.
    status(w, 'bad');
    if (error instanceof ApiError && error.status < 500 && w.refused !== sent) {
      w.refused = sent;
      failed(error);
    }
    setTimeout(
      async () => {
        while (S.offline) await wait(500);
        void pump(Object.assign(w, { due: true }));
      },
      error instanceof ApiError && error.status < 500 ? 15_000 : RETRY,
    );
  }
}

addEventListener('beforeunload', (event) => {
  if ([...writers.values()].some(dirty)) event.preventDefault();
});
addEventListener('blur', () => {
  for (const w of writers.values()) if (dirty(w) && w.status !== 'bad') plan(w, 0);
});

export interface Doc {
  value: string;
  clashes: Held[];
  save(body: string): void;
  /** He left the text: what is pending goes now. */
  leave(): void;
  /** The editor closes and leaves here what he had not decided. */
  keep(clashes: Held[]): void;
  /** Files that were on their way when the text was closed: they are shown again. */
  files(): string[];
  /** The text closes with files on their way: each one goes to the end when it is up. */
  leaveFiles(ids: string[]): void;
}

const left = new Map<string, Set<string>>();
function leaveFiles(doc: string, ids: string[]): void {
  if (!ids.length) return;
  const mine = new Set(ids);
  left.set(doc, mine);
  for (const id of ids) {
    let told = false;
    watchUpload(id, (u) => {
      if (!mine.has(id)) return false;
      if (u.state === 'fail' && !told) toast(s.upload.left(u.name), s.upload.again, () => retryUpload(id));
      told = u.state === 'fail';
      return u.state !== 'ok' && u.state !== 'gone';
    });
    void uploaded(id).then(async (done) => {
      if (!mine.delete(id) || !done) return;
      await send('editDocument', doc, { op: 'append', text: fileText(done) }).catch(failed);
      void details.invalidateQueries({ queryKey: ['document', doc] });
      void details.invalidateQueries({ queryKey: ['task'] });
    });
  }
}
function takeFiles(doc: string): string[] {
  const ids = [...(left.get(doc) ?? [])];
  left.get(doc)?.clear();
  return ids;
}

export function useDocument(fresh: BoardDocument | undefined, editor: RefObject<EditorHandle | null>): Doc {
  const [, draw] = useReducer((n: number) => n + 1, 0);
  const id = fresh?.id;
  if (fresh && !writers.has(fresh.id))
    writers.set(fresh.id, { now: fresh, text: fresh.body, fresh: null, status: null, since: 0, due: false, running: false, refused: null, timers: [], fade: undefined, editor: null, openedAt: '', clashes: [], unread: null, listeners: new Set(), tick: 0, session: newId(), savedAt: 0 });
  const w = id ? writers.get(id)! : null;
  useEffect(() => {
    if (!w) return;
    w.listeners.add(draw);
    w.editor = editor;
    w.openedAt = new Date().toISOString();
    return () => {
      w.listeners.delete(draw);
      if (w.editor === editor) w.editor = null;
      if (w.unread) tell(w, { unread: null });
    };
  }, [w]);
  useEffect(() => {
    if (!w || !fresh || fresh.version <= w.now.version) return;
    w.fresh = fresh;
    void pump(w);
  }, [w, fresh]);
  const save = useCallback(
    (body: string) => {
      if (!w || body === w.text) return;
      w.text = body;
      if (dirty(w)) plan(w);
      else tell(w, { since: 0, status: w.status === 'ok' ? 'ok' : null });
    },
    [w],
  );
  const leave = useCallback(() => void (w && dirty(w) && w.status !== 'bad' && plan(w, 0)), [w]);
  const keep = useCallback((clashes: Held[]) => void (w && (w.clashes = clashes)), [w]);
  return { value: w?.text ?? '', clashes: w?.clashes ?? [], save, leave, keep, files: () => (id ? takeFiles(id) : []), leaveFiles: (ids) => void (id && leaveFiles(id, ids)) };
}

/** How the saving goes and who changed it, for the line beside the text. */
export function useSaving(id: string | undefined): { status: Saving; unread: string | null } {
  const w = id ? writers.get(id) : undefined;
  useSyncExternalStore(
    useCallback(
      (run) => {
        w?.listeners.add(run);
        return () => void w?.listeners.delete(run);
      },
      [w],
    ),
    () => w?.tick ?? 0,
  );
  return { status: w?.status ?? null, unread: w?.unread ?? null };
}
export const seen = (id: string): void => {
  const w = writers.get(id);
  if (w?.unread) tell(w, { unread: null });
  w?.editor?.current?.clearMarks();
};
/** What he sees now, also before it is saved. */
export const textOf = (id: string): string | undefined => writers.get(id)?.text;
/** Waits until what he wrote is on the server. */
export async function settled(id: string): Promise<void> {
  const w = writers.get(id);
  for (let i = 0; w && (dirty(w) || w.running) && i < 60; i++) {
    if (!w.running) plan(w, 0);
    await wait(50);
  }
}

export const prefetch = (id: string): void => void (S.offline || S.mode !== 'ready' || taskOf(id)?.origin !== 'local' || details.prefetchQuery({ queryKey: ['task', id], queryFn: () => api().task(id) }));
