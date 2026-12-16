import type { Project, Task } from '@task-board/core';
import { EASE, MS } from '@task-board/tokens';
import { useLayoutEffect, useRef } from 'react';
import { doneOf, waiting } from '../derive.ts';
import { Icon } from '../icons.tsx';
import { choose, chooseAll, clear } from '../list.ts';
import { reduced } from '../motion.ts';
import { S } from '../store.ts';
import { s } from '../strings/index.ts';
import { moveChosen } from './ListMenus.tsx';

function Item({ task: t }: { task: Task }) {
  const on = S.sel.includes(t.id);
  const [done, total] = doneOf(t.id);
  return (
    <div className={`so${on ? ' sel' : ''}${S.open === t.id ? ' at' : ''}`} data-id={t.id} role="listitem" tabIndex={0}>
      <button type="button" className="so-tick" tabIndex={-1} role="checkbox" aria-checked={on} aria-label={s.sort.choose(t.title)} onClick={() => choose(t.id)}>
        <Icon name="check" />
      </button>
      <button type="button" className="so-t" tabIndex={-1} data-open={t.id}>
        <span>{t.title}</span>
        {total > 0 && (
          <small>
            <Icon name="sub" />
            {s.sort.subs(done, total)}
          </small>
        )}
      </button>
      <span className="num">{t.key}</span>
    </div>
  );
}

/** What has no project yet is only a list to empty: no goal, no launch. */
export function Sort({ project }: { project: Project }) {
  const list = waiting(project.id);
  const all = list.length > 0 && list.every((t) => S.sel.includes(t.id));
  return (
    <section className="so-page">
      {list.length > 0 ? (
        <>
          <header>
            <p className="num">{s.sort.count(list.length)}</p>
            <button type="button" className="link" onClick={() => (all ? clear() : chooseAll(list.map((t) => t.id)))}>
              {all ? s.sort.none : s.sort.all}
            </button>
          </header>
          <div className="so-list" role="list">
            {list.map((t) => (
              <Item key={t.id} task={t} />
            ))}
          </div>
        </>
      ) : (
        <div className="so-none">
          <h3>{s.sort.done}</h3>
          <p>{s.sort.doneHelp}</p>
        </div>
      )}
    </section>
  );
}

/** What to do with the chosen tasks. */
export function Chosen() {
  const el = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => void (reduced() || el.current!.animate([{ opacity: 0, transform: 'translate(-50%, 10px)' }, { opacity: 1, transform: 'translate(-50%, 0)' }], { duration: MS.mid, easing: EASE.out })), []);
  return (
    <div id="sel-bar" ref={el} role="toolbar" aria-label={s.sort.bar}>
      <span className="num" role="status">
        {s.sort.chosen(S.sel.length)}
      </span>
      <button type="button" id="sel-move" aria-haspopup="dialog" aria-keyshortcuts="M" onClick={moveChosen}>
        {s.sort.move}
        <kbd>M</kbd>
      </button>
      <button type="button" aria-label={s.sort.drop} title={s.sort.dropTitle} onClick={clear}>
        <Icon name="x" />
      </button>
    </div>
  );
}
