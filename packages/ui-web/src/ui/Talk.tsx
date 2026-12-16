import { newId, type Comment, type CommentTarget } from '@task-board/core';
import { EASE, MS } from '@task-board/tokens';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { isEnlarged } from '../editor/enlarge.ts';
import { MarkdownEditor, type EditorHandle } from '../editor/MarkdownEditor.tsx';
import { MarkdownView } from '../editor/MarkdownView.tsx';
import { Icon } from '../icons.tsx';
import { popupOpen } from '../menu.ts';
import { reduced } from '../motion.ts';
import { os } from '../platform/browser.ts';
import { reading, S } from '../store.ts';
import { s } from '../strings/index.ts';
import { details, failed, send, toast } from '../sync.ts';
import { settled, unfinished, useProgress, withFiles } from '../uploads.ts';
import { who } from '../derive.ts';
import { ago, atTime } from '../words.ts';

export interface Place {
  type: CommentTarget;
  id: string;
  /** Where its files go. */
  space: string;
}
const again = () => Promise.all([details.invalidateQueries({ queryKey: ['task'] }), details.invalidateQueries({ queryKey: ['comments'] })]);
const sends = (event: KeyboardEvent) => event.key === 'Enter' && (event.metaKey || event.ctrlKey);

export function Attach({ editor, children }: { editor: React.RefObject<EditorHandle | null>; children?: React.ReactNode }) {
  const file = useRef<HTMLInputElement>(null);
  return (
    <div className="att" onPointerDown={(e) => e.preventDefault()}>
      <button type="button" title={s.task.attachTitle} onClick={() => file.current!.click()}>
        <Icon name="clip" />
        {s.task.attach}
      </button>
      <Files input={file} editor={editor} />
      {children}
    </div>
  );
}
const Files = ({ input, editor }: { input: React.RefObject<HTMLInputElement | null>; editor: React.RefObject<EditorHandle | null> }) => (
  <input
    ref={input}
    hidden
    multiple
    type="file"
    onChange={(e) => {
      const files = [...e.target.files!];
      e.target.value = '';
      editor.current?.addFiles(files);
    }}
  />
);

function Say({ comment: c, place }: { comment: Comment; place: Place }) {
  const [editing, edit] = useState(false);
  const [body, setBody] = useState(c.body);
  const progress = useProgress(editing ? '' : body);
  const article = useRef<HTMLElement>(null);
  const editor = useRef<EditorHandle>(null);
  const over = useRef(false);
  const mine = c.author.id === S.me?.id;
  useLayoutEffect(() => setBody(c.body), [c.body]);

  const save = (next: string) => {
    if (next === body) return;
    setBody(next);
    // With files still on their way, others see the change when they are up.
    if (!unfinished(next)) return void send('editComment', c.id, withFiles(next)).then(again, failed);
    void settled(next).then((text) => (text ? send('editComment', c.id, text) : send('archiveComment', c.id)).then(again, failed));
  };
  const start = () => {
    over.current = false;
    edit(true);
    requestAnimationFrame(() => {
      editor.current?.focus(true);
      article.current?.querySelector('.att')?.scrollIntoView({ block: 'nearest' });
    });
  };
  const stop = (drop = false) => {
    if (over.current) return;
    over.current = true;
    const next = editor.current?.read() ?? body;
    edit(false);
    if (!drop && next.trim()) return save(next);
    send('archiveComment', c.id).then(again, failed);
    toast(s.toast.commentGone, s.app.undo, () => void send('addComment', { target_type: place.type, target: place.id, body }).then(again, failed));
  };

  return (
    <article
      ref={article}
      className={editing ? 'say now' : 'say'}
      onBlur={() =>
        // A menu or a picture in large is still the same comment.
        editing && setTimeout(() => document.hasFocus() && !article.current?.contains(document.activeElement) && !popupOpen() && !isEnlarged() && stop(), 150)
      }
    >
      <header>
        <b>{who(c.author)}</b>
        <time dateTime={c.created_at} title={atTime(c.created_at)} className={progress === 'stuck' ? 'warn' : undefined}>
          {progress ? progressText(progress) : Date.now() - Date.parse(c.created_at) < 90_000 ? s.task.now : ago(c.created_at)}
        </time>
        {mine && !reading() && (
          <button type="button" className="s-edit" onPointerDown={(e) => e.preventDefault()} onClick={() => (editing ? stop() : start())}>
            {editing ? s.app.done : s.task.edit}
          </button>
        )}
      </header>
      {editing ? (
        <>
          <MarkdownEditor
            ref={editor}
            variant="compact"
            value={body}
            label={s.task.editing}
            onChange={() => {}}
            space={place.space}
            note
            onError={failed}
            onKey={(event) => {
              if (!sends(event)) return false;
              stop();
              return true;
            }}
          />
          <Attach editor={editor}>
            <button type="button" onClick={() => stop(true)}>
              {s.task.remove}
            </button>
          </Attach>
        </>
      ) : (
        <MarkdownView value={body} {...(mine && !reading() && { onTick: save })} />
      )}
    </article>
  );
}

// A note is sent at once, also with files on their way: it waits here and goes out when they are up.

const progressText = (p: string) => (p === 'stuck' ? s.upload.unsent : s.upload.sending(Number(p)));

interface Waiting {
  id: string;
  place: Place;
  body: string;
  /** The server did not take it. */
  bad: boolean;
  made?: Comment;
}
let outbox: Waiting[] = [];
const watchers = new Set<() => void>();
const setOutbox = (next: Waiting[]) => {
  outbox = next;
  for (const run of watchers) run();
};
const subscribe = (run: () => void) => (watchers.add(run), () => void watchers.delete(run));
const change = (id: string, next: Partial<Waiting>) => setOutbox(outbox.map((w) => (w.id === id ? { ...w, ...next } : w)));

async function deliver({ id, place, body }: Waiting): Promise<void> {
  change(id, { bad: false });
  const text = await settled(body);
  if (!text) return setOutbox(outbox.filter((w) => w.id !== id));
  try {
    change(id, { made: await send('addComment', { target_type: place.type, target: place.id, body: text }) });
    await again();
    setOutbox(outbox.filter((w) => w.id !== id));
  } catch (error) {
    change(id, { bad: true });
    failed(error);
  }
}
addEventListener('beforeunload', (event) => {
  if (outbox.some((w) => !w.made)) event.preventDefault();
});

function Unsent({ note }: { note: Waiting }) {
  const progress = useProgress(note.body);
  const stuck = note.bad || progress === 'stuck';
  return (
    <article className="say">
      <header>
        <b>{S.me && who(S.me)}</b>
        <time className={stuck ? 'warn' : undefined} role="status">
          {stuck ? s.upload.unsent : progress ? progressText(progress) : s.task.now}
        </time>
        {note.bad && (
          <button type="button" className="link" onClick={() => void deliver(note)}>
            {s.upload.again}
          </button>
        )}
      </header>
      <MarkdownView value={note.body} />
    </article>
  );
}

export function Talk({ comments, place }: { comments: Comment[]; place: Place }) {
  const waiting = useSyncExternalStore(subscribe, () => outbox).filter((w) => w.place.id === place.id && !comments.some((c) => c.id === w.made?.id));
  return (
    <>
      {comments.map((c) => (
        <Say key={c.id} comment={c} place={place} />
      ))}
      {waiting.map((w) => (
        <Unsent key={w.id} note={w} />
      ))}
    </>
  );
}

/** A comment is there as soon as the server has it, before the list comes back. */
export function useTalk(comments: Comment[] | undefined): [Comment[], (c: Comment) => void] {
  const [extra, set] = useState<Comment[]>([]);
  useEffect(() => set([]), [comments]);
  const list = comments ?? [];
  const add = (c: Comment) => {
    flushSync(() => set((x) => [...x, c]));
    void again();
  };
  return [[...list, ...extra.filter((c) => !list.some((x) => x.id === c.id))], add];
}

/** What is being written in each place, until it is sent. */
const drafts = new Map<string, string>();

/** Clip, text, send. Enter is a new line, so nothing goes out by accident. */
export function Composer({ place, editor, sent }: { place: Place; editor: React.RefObject<EditorHandle | null>; sent: (c: Comment | null) => void }) {
  const [text, setText] = useState(drafts.get(place.id) ?? '');
  const first = useRef(text);
  const file = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const busy = useRef(false);
  const write = (next: string) => {
    if (next) drafts.set(place.id, next);
    else drafts.delete(place.id);
    setText(next);
  };
  const go = async () => {
    const body = withFiles(editor.current?.read() ?? '');
    if (!body || busy.current) return;
    busy.current = true;
    try {
      const note: Waiting | null = unfinished(body) ? { id: newId(), place, body, bad: false } : null;
      const made = note ? null : await send('addComment', { target_type: place.type, target: place.id, body });
      editor.current?.reset('');
      write('');
      if (made) sent(made);
      if (note) {
        flushSync(() => setOutbox([...outbox, note]));
        sent(null);
        void deliver(note);
      }
      const say = [...(box.current?.parentElement?.querySelectorAll('.say') ?? [])].at(-1);
      if (!reduced()) say?.animate([{ opacity: 0, transform: 'translateY(14px)' }, { opacity: 1, transform: 'none' }], { duration: MS.mid, easing: EASE.out });
      editor.current?.focus();
    } catch (error) {
      failed(error);
    }
    busy.current = false;
  };
  return (
    <div ref={box} className={text ? 'd-say ready' : 'd-say'} onClick={(e) => e.target === e.currentTarget && editor.current?.focus(true)}>
      <button type="button" className="clip" aria-label={s.task.attachTitle} title={s.task.attach} onPointerDown={(e) => e.preventDefault()} onClick={() => file.current!.click()}>
        <Icon name="clip" />
      </button>
      <Files input={file} editor={editor} />
      <div className="say-in">
        <MarkdownEditor
          ref={editor}
          variant="compact"
          value={first.current}
          label={s.task.say}
          hint={s.task.say}
          readOnly={reading()}
          onChange={write}
          space={place.space}
          note
          onError={failed}
          onKey={(event) => {
            if (!sends(event)) return false;
            event.preventDefault();
            void go();
            return true;
          }}
        />
      </div>
      <button type="button" className="send" aria-label={s.task.send} title={s.task.sendTitle(os === 'mac' ? '⌘ ' : 'Ctrl + ')} tabIndex={text ? 0 : -1} onPointerDown={(e) => e.preventDefault()} onClick={() => void go()}>
        <Icon name="check" />
      </button>
    </div>
  );
}
