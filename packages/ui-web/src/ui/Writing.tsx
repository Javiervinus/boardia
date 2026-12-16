import type { ActorRef, Page } from '@task-board/core';
import { EASE, MS } from '@task-board/tokens';
import { useRef, useState } from 'react';
import { who } from '../derive.ts';
import { useSaving } from '../documents.ts';
import { MarkdownEditor, type EditorHandle } from '../editor/MarkdownEditor.tsx';
import { Icon } from '../icons.tsx';
import { showMenu } from '../menu.ts';
import { reduced } from '../motion.ts';
import { reading, S } from '../store.ts';
import { s } from '../strings/index.ts';
import { details, failed, send, toast } from '../sync.ts';
import { settled, unfinished, withFiles } from '../uploads.ts';
import { ago } from '../words.ts';
import { openTime, TimeBy } from './Past.tsx';

/** One quiet place beside the text: how the saving goes, who changed it, or that it is only his. */
export function WritingLine({ doc, what, lock, task }: { doc: string | undefined; what: () => void; lock?: boolean | undefined; task?: boolean }) {
  const { status, unread } = useSaving(doc);
  return (
    <span className="r3-line" role="status">
      {status ? (
        <span className={status === 'bad' ? 'r3-save warn' : 'r3-save'}>
          {status === 'ok' && <Icon name="check" />}
          {s.save[status]}
        </span>
      ) : unread ? (
        <>
          {task && s.save.changedText(unread)}
          <button type="button" className="link" onClick={what}>
            {s.save.what}
          </button>
        </>
      ) : (
        lock && (
          <span className="r3-lock">
            <Icon name="lock" />
            {s.lock.line}
          </span>
        )
      )}
    </span>
  );
}

function setLock(page: Page, locked: boolean): void {
  const put = (value: boolean) => {
    details.setQueryData<{ pages: Page[] }>(['project', page.project_id], (old) => old && { ...old, pages: old.pages.map((x) => (x.id === page.id ? { ...x, locked: value } : x)) });
    return send('patchPage', page.id, { locked: value }).then(() => details.invalidateQueries({ queryKey: ['project', page.project_id] }), failed);
  };
  void put(locked);
  toast(locked ? s.lock.on : s.lock.off, s.app.undo, () => void put(!locked));
}

/** Who wrote last, the state of the text and the options of the page. */
export function PageMeta({ page, by }: { page: Page; by: { author: ActorRef; at: string } | null }) {
  const time = S.time?.doc === page.document_id;
  const past = () => void openTime(page.document_id);
  return (
    <div className="r3-meta" data-doc={page.document_id}>
      {time ? (
        <TimeBy />
      ) : (
        <>
          {by && (
            <button type="button" className="by" title={s.past.seeTitle} onClick={past}>
              {s.left.by(who(by.author), ago(by.at))}
            </button>
          )}
          <WritingLine doc={page.document_id} what={past} lock={page.locked} />
          <button
            type="button"
            className="tool"
            aria-label={s.lock.options}
            title={s.lock.options}
            aria-haspopup="menu"
            onClick={(e) => showMenu(e.currentTarget.getBoundingClientRect(), [{ name: s.past.see, disabled: reading(), run: past }, null, { name: s.lock.only, on: page.locked, disabled: reading(), run: () => setLock(page, !page.locked) }], true)}
          >
            <Icon name="more" />
          </button>
        </>
      )}
    </div>
  );
}

/** A text the editor would spoil: it is read here, its original can be seen, and something can be added at the end. */
export function Guard({ doc, body, space, task, children }: { doc: string; body: string; space: string; task?: boolean; children: React.ReactNode }) {
  const [raw, setRaw] = useState(false);
  const tail = useRef<EditorHandle>(null);
  const box = useRef<HTMLDivElement>(null);
  const busy = useRef(false);
  const add = async () => {
    let text = withFiles(tail.current?.read() ?? '');
    if (!text || busy.current) return;
    busy.current = true;
    if (unfinished(text)) {
      text = await settled(text);
      // He may have written more while the file went up. If the page was closed, what he left is what goes.
      if (tail.current) {
        busy.current = false;
        return void (box.current?.contains(document.activeElement) || add());
      }
      if (!text) return;
    }
    try {
      const saved = await send('editDocument', doc, { op: 'append', text });
      tail.current?.reset('');
      if (details.getQueryData(['document', doc])) details.setQueryData(['document', doc], saved);
      void details.invalidateQueries({ queryKey: ['task'] });
    } catch (error) {
      failed(error);
    }
    busy.current = false;
  };
  const fade = (el: HTMLElement | null) => void (el && !reduced() && el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: MS.mid, easing: EASE.out }));
  return (
    <>
      <div className="r3-strip">
        <Icon name="lock" />
        <p>
          {task ? s.guard.task : s.guard.text} {s.guard.why}
        </p>
        <button type="button" className="link" aria-pressed={raw} onClick={() => setRaw(!raw)}>
          {raw ? s.guard.page : s.guard.raw}
        </button>
      </div>
      {raw ? (
        <pre className="r3-pre" ref={fade}>
          {body}
        </pre>
      ) : (
        <>
          {children}
          {!reading() && (
            <div className="r3-tail" ref={box}>
              <MarkdownEditor
                ref={tail}
                variant="compact"
                value=""
                label={s.guard.add}
                hint={s.guard.hint}
                onChange={() => {}}
                space={space}
                note
                onError={failed}
                onFocus={(on) => void (on || add())}
                onKey={(event) => {
                  if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return false;
                  event.preventDefault();
                  void add();
                  return true;
                }}
              />
            </div>
          )}
        </>
      )}
    </>
  );
}
