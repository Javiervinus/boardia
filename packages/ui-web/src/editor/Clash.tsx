import { parseMarkdown, type Clash as Found } from '@task-board/core';
import { EASE, MS } from '@task-board/tokens';
import { useLayoutEffect, useMemo, useRef } from 'react';
import { diffTree } from '../diff.ts';
import { Icon } from '../icons.tsx';
import { reduced } from '../motion.ts';
import { s } from '../strings/index.ts';
import { TreeView } from './MarkdownView.tsx';

/** What another one wrote over the same paragraph, until he decides. */
export interface Held extends Omit<Found, 'count'> {
  id: string;
  /** Empty when it was himself, on another device. */
  who: string;
}
export type Choice = 'theirs' | 'both' | 'mine';
export interface ClashHooks {
  choose(id: string, choice: Choice): void;
  /** Already seen: it comes back without moving. */
  shown: Set<string>;
}

export const unroll = (el: HTMLElement, open: boolean): Promise<unknown> => {
  if (reduced()) return Promise.resolve();
  const { height, marginTop, marginBottom, paddingTop, paddingBottom } = getComputedStyle(el);
  const full = { height, marginTop, marginBottom, paddingTop, paddingBottom, opacity: 1, overflow: 'hidden' };
  const none = { height: '0px', marginTop: '0px', marginBottom: '0px', paddingTop: '0px', paddingBottom: '0px', opacity: 0, overflow: 'hidden' };
  return el.animate(open ? [none, full] : [full, none], { duration: MS.mid, easing: EASE.move, fill: open ? 'none' : 'forwards' }).finished.catch(() => {});
};

export function Clash({ held, hooks }: { held: Held; hooks: ClashHooks }) {
  const row = useRef<HTMLDivElement>(null);
  const tree = useMemo(() => diffTree(parseMarkdown(held.base), parseMarkdown(held.theirs)), [held.base, held.theirs]);
  useLayoutEffect(() => {
    const el = row.current!.parentElement!;
    el.role = 'group';
    el.ariaLabel = s.clash.label(held.who);
    if (hooks.shown.has(held.id)) return;
    hooks.shown.add(held.id);
    void unroll(el, true);
  }, []);
  const choose = (choice: Choice) => () => {
    row.current!.inert = true;
    void unroll(row.current!.parentElement!, false).then(() => hooks.choose(held.id, choice));
  };
  return (
    <>
      <p>{s.clash.head(held.who)}</p>
      <TreeView tree={tree} added />
      <div className="r3-do" ref={row} onMouseDown={(event) => event.preventDefault()}>
        <button type="button" className="btn" onClick={choose('theirs')}>
          {s.clash.use}
        </button>
        <button type="button" className="btn" onClick={choose('both')}>
          {s.clash.both}
        </button>
        <button type="button" className="tool" title={s.clash.mine} aria-label={s.clash.mine} onClick={choose('mine')}>
          <Icon name="x" />
        </button>
      </div>
    </>
  );
}
