import type { TaskDetail, Task } from '@task-board/core';
import { EASE, MS } from '@task-board/tokens';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { statusOf, taskOf, who } from '../derive.ts';
import { closeCard, openCard } from '../detail.ts';
import { align } from '../diff.ts';
import { seen, settled } from '../documents.ts';
import { unroll } from '../editor/Clash.tsx';
import { TreeView } from '../editor/MarkdownView.tsx';
import { Icon } from '../icons.tsx';
import { reduced } from '../motion.ts';
import { linesOf, treeOf, versionsOf, whatOf, type Line, type Version } from '../past.ts';
import { S, update } from '../store.ts';
import { s } from '../strings/index.ts';
import { api, denied, details, failed, say, send, toast } from '../sync.ts';
import { dateOf, days } from '../words.ts';

const stamp = (v: Version, list: Version[]) => s.date.stamp(days(v.at), dateOf(v.at), v === list[0] && Date.now() - Date.parse(v.at) < 90_000, list.some((x) => x !== v && dateOf(x.at).toDateString() === dateOf(v.at).toDateString()));
const byOf = (v: Version, list: Version[]) => {
  const when = stamp(v, list);
  return s.left.by(who(v.author), when.charAt(0).toLowerCase() + when.slice(1));
};
const fresh = () => Promise.all([details.invalidateQueries({ queryKey: ['document'] }), details.invalidateQueries({ queryKey: ['task'] }), details.invalidateQueries({ queryKey: ['past'] })]);

/** Going back is one more version, so it can be undone the same way. */
async function goBack(doc: string, to: string, now: string, text: string): Promise<void> {
  await send('restoreVersion', doc, to);
  await fresh();
  toast(text, s.app.undo, () => void send('restoreVersion', doc, now).then(fresh, failed));
}

// The history of a page: the page itself goes back in time.

let opening = '';
export async function openTime(doc: string): Promise<void> {
  if (denied() || S.time || opening === doc) return;
  opening = doc;
  closeCard(true);
  (document.activeElement as HTMLElement | null)?.blur();
  seen(doc);
  try {
    await settled(doc);
    const list = versionsOf(await api().versions(doc, true));
    if (list.length && document.querySelector(`#project [data-doc="${doc}"]`)) update(() => (S.time = { doc, list, i: 0 }));
  } catch (error) {
    failed(error);
  }
  opening = '';
}
export function closeTime(quick = false): void {
  if (!S.time) return;
  flushSync(() => update(() => (S.time = null)));
  if (quick) return;
  if (!reduced()) document.querySelector('#project aside')?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: MS.mid, easing: EASE.out });
  document.querySelector<HTMLElement>('#project .r3-meta button')?.focus({ preventScroll: true });
}
function look(i: number): void {
  const t = S.time;
  if (!t || t.i === i || !t.list[i]) return;
  update(() => (S.time = { ...t, i }));
  say(`${byOf(t.list[i], t.list)}. ${whatOf(t.list[i], S.me?.id)}.`);
}
function restore(): void {
  const t = S.time;
  if (!t?.i || denied()) return;
  const v = t.list[t.i]!;
  goBack(t.doc, v.id, t.list[0]!.id, s.past.restored(s.date.of(days(v.at), dateOf(v.at)))).then(() => closeTime(), failed);
}

/** Who and when, turning like a counter between versions. */
export function TimeBy() {
  const el = useRef<HTMLSpanElement>(null);
  const t = S.time!;
  const last = useRef(t.i);
  useLayoutEffect(() => {
    if (last.current !== t.i && !reduced()) el.current!.animate([{ opacity: 0, transform: `translateY(${t.i < last.current ? -6 : 6}px)` }, { opacity: 1, transform: 'none' }], { duration: MS.short, easing: EASE.out });
    last.current = t.i;
  }, [t.i]);
  return (
    <span className="by" ref={el}>
      {byOf(t.list[t.i]!, t.list)}
    </span>
  );
}

interface Unit {
  text: string;
  tag: string;
  el: HTMLElement;
  top: number;
}
const units = (box: HTMLElement): Unit[] =>
  [...box.querySelectorAll<HTMLElement>('.rich > :not(ul, ol, .tb), .rich > :is(ul, ol) > li, .rich > .tb tr')].map((el) => {
    const now = [...el.childNodes].length ? (el.cloneNode(true) as HTMLElement) : el;
    if (now !== el) for (const gone of now.querySelectorAll('del.old')) gone.remove();
    return { text: now.textContent?.trim() ? now.textContent : (el.textContent ?? ''), tag: el.tagName, el, top: el.getBoundingClientRect().top };
  });

/** Every part keeps its identity between versions, so it moves to its place instead of being drawn again. */
export function Past() {
  const box = useRef<HTMLDivElement>(null);
  const before = useRef<Unit[] | null>(null);
  const t = S.time!;
  const tree = treeOf(t.list[t.i]!);
  useLayoutEffect(() => {
    const now = units(box.current!);
    const old = before.current;
    before.current = now;
    const fade = (el: Element, duration: number, opacity = 0) => el.animate([{ opacity }, { opacity: 1 }], { duration, easing: EASE.out });
    if (reduced()) return void (old && fade(box.current!, MS.short, 0.3));
    if (!old) return box.current!.querySelectorAll('ins, del.old').forEach((el) => fade(el, MS.long, 0.2));
    for (const pair of align(old, now, (x) => x.tag + x.text, (x) => x.text, (x, y) => x.tag === y.tag)) {
      if (!pair.b) continue;
      if (!pair.a) {
        fade(pair.b.el, MS.mid);
        continue;
      }
      const dy = pair.a.top - pair.b.top;
      if (Math.abs(dy) > 0.5) pair.b.el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: MS.long, easing: EASE.move });
      for (const el of pair.b.el.querySelectorAll('ins, del.old')) fade(el, MS.long);
    }
  }, [tree]);
  // Places are measured where the page is now, not where it was before he scrolled.
  useEffect(() => {
    const host = document.getElementById('project')!;
    let last = host.scrollTop;
    const scroll = () => {
      for (const unit of before.current ?? []) unit.top += last - host.scrollTop;
      last = host.scrollTop;
    };
    host.addEventListener('scroll', scroll);
    return () => host.removeEventListener('scroll', scroll);
  }, []);
  useEffect(() => {
    const near = setTimeout(() => [t.i + 1, t.i - 1].forEach((i) => t.list[i] && treeOf(t.list[i])), 60);
    return () => clearTimeout(near);
  }, [t.i]);
  return (
    <div className="r3-past" ref={box}>
      <TreeView key={t.i} tree={tree} />
    </div>
  );
}

export function Versions() {
  const t = S.time!;
  const column = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const dot = useRef<HTMLElement>(null);
  const what = useMemo(() => t.list.map((v) => whatOf(v, S.me?.id)), [t.list]);
  useLayoutEffect(() => {
    if (!reduced()) column.current!.animate([{ opacity: 0, transform: 'translateX(10px)' }, { opacity: 1, transform: 'none' }], { duration: MS.mid, easing: EASE.out });
    list.current!.focus({ preventScroll: true });
    // Going anywhere else is leaving it.
    return () => void (S.time && update(() => (S.time = null)));
  }, []);
  useLayoutEffect(() => {
    const row = list.current!.children[t.i] as HTMLElement;
    dot.current!.style.transform = `translateY(${row.offsetTop + 11}px)`;
    row.scrollIntoView({ block: 'nearest' });
  }, [t.i]);
  const at = (e: React.PointerEvent) => {
    const row = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-ver]');
    if (row) look(Number(row.dataset.ver));
  };
  const held = useRef(false);
  return (
    <div className="r3-vers" ref={column}>
      <header>
        <h3>{s.past.title}</h3>
        <button type="button" className="tool" aria-label={s.past.close} title={s.past.closeTitle} onClick={() => closeTime()}>
          <Icon name="x" />
        </button>
      </header>
      <div className="r3-list">
        <ol
          ref={list}
          role="listbox"
          aria-label={s.past.versions}
          aria-activedescendant={`ver-${t.i}`}
          tabIndex={0}
          onPointerDown={(e) => {
            if (e.button) return;
            e.preventDefault();
            list.current!.focus({ preventScroll: true });
            held.current = true;
            at(e);
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => held.current && at(e)}
          onPointerUp={() => (held.current = false)}
          onPointerCancel={() => (held.current = false)}
          onKeyDown={(e) => {
            const step = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
            if (!step && e.key !== 'Enter') return;
            e.preventDefault();
            e.stopPropagation();
            if (step) look(t.i + step);
            else restore();
          }}
        >
          {t.list.map((v, i) => (
            <li key={v.id} id={`ver-${i}`} className="ver" role="option" data-ver={i} aria-selected={i === t.i}>
              <b>{stamp(v, t.list)}</b>
              <span>{s.past.row(who(v.author), what[i]!)}</span>
            </li>
          ))}
        </ol>
        <i className="r3-now" ref={dot} />
      </div>
      <p className={t.i ? 'r3-back' : 'r3-back off'}>
        <button type="button" className="btn ink" disabled={!t.i} onClick={restore}>
          {s.past.restore}
        </button>
      </p>
    </div>
  );
}

// The history of a task: one list for people, agents and integrations. A change of text opens in place.

export async function openTaskPast(id: string, text = false): Promise<void> {
  if (denied()) return;
  if (S.open !== id) openCard(id, { quick: true });
  const known = details.getQueryData<TaskDetail>(['task', id]);
  if (known) {
    seen(known.description.id);
    await settled(known.description.id);
  }
  if (S.open === id) update(() => (S.past = { id, text }));
}
export function closeTaskPast(quick = false): void {
  if (!S.past) return;
  flushSync(() => update(() => (S.past = null)));
  const under = document.querySelector('#detail .d-scroll');
  if (!quick && !reduced()) under?.animate([{ opacity: 0, transform: 'translateX(-16px)' }, { opacity: 1, transform: 'none' }], { duration: MS.mid, easing: EASE.out });
  document.getElementById('detail')!.focus({ preventScroll: true });
}

function Row({ line, first, doc, now }: { line: Line; first: boolean; doc: string; now: string | undefined }) {
  const [on, set] = useState(first);
  const moved = useRef(false);
  const box = useRef<HTMLDivElement>(null);
  const v = line.text;
  useLayoutEffect(() => void (on && moved.current && unroll(box.current!, true)), [on]);
  const row = (
    <>
      <Icon name={line.icon} />
      <span>
        <b>{line.who}</b> {line.what}
        {line.note && <small>{line.note}</small>}
      </span>
      <time className="num" dateTime={line.at}>
        {s.date.clock(dateOf(line.at))}
      </time>
    </>
  );
  if (!v)
    return (
      <li>
        <div>{row}</div>
      </li>
    );
  return (
    <li>
      <button
        type="button"
        aria-expanded={on}
        onClick={() => {
          moved.current = true;
          if (on) void unroll(box.current!, false).then(() => set(false));
          else set(true);
        }}
      >
        {row}
        <Icon name="next" className="ch" />
      </button>
      {on && (
        <div className="r3-diff" ref={box}>
          <TreeView tree={treeOf(v)} />
          <button type="button" className="link" onClick={() => void (denied() || (now && goBackTo(doc, v, now)))}>
            {s.past.textBack}
          </button>
        </div>
      )}
    </li>
  );
}
async function goBackTo(doc: string, v: Version, now: string): Promise<void> {
  try {
    const older = (await api().versions(doc)).filter((x) => x.state === 'saved' && x.number! < v.number)[0];
    if (!older) return;
    await goBack(doc, older.id, now, s.past.textRestored);
    closeTaskPast(true);
  } catch (error) {
    failed(error);
  }
}

export function TaskPast({ task: t, data }: { task: Task; data: TaskDetail | undefined }) {
  const el = useRef<HTMLDivElement>(null);
  const doc = data?.description.id;
  const { data: got } = useQuery(
    {
      queryKey: ['past', t.id],
      enabled: !!doc,
      staleTime: 0,
      queryFn: async () => {
        const [events, versions] = await Promise.all([api().history({ task: t.id, subtasks: 1, limit: 200 }), api().versions(doc!, true)]);
        return { events, versions: versionsOf(versions) };
      },
    },
    details,
  );
  useLayoutEffect(() => {
    const under = el.current!.parentElement!.querySelector('.d-scroll');
    if (!reduced()) {
      el.current!.animate([{ opacity: 0, transform: 'translateX(24px)' }, { opacity: 1, transform: 'none' }], { duration: MS.mid, easing: EASE.out });
      under?.animate([{ opacity: 1, transform: 'none', visibility: 'visible' }, { opacity: 0, transform: 'translateX(-16px)', visibility: 'visible' }], { duration: MS.short, easing: EASE.out });
    }
    el.current!.querySelector<HTMLElement>('.link')!.focus({ preventScroll: true });
    return () => void (S.past?.id === t.id && update(() => (S.past = null)));
  }, []);
  const lines = useMemo(
    () => got && data && linesOf({ task: t, ...got, comments: data.comments, commits: data.commits, titles: (id) => taskOf(id)?.title, states: (x) => statusOf(x)?.name ?? x, me: S.me?.id }),
    [got, data],
  );
  const days_ = Map.groupBy(lines ?? [], (line) => dateOf(line.at).toDateString());
  const first = S.past?.text ? lines?.find((line) => line.text) : undefined;
  return (
    <div className="r3-hist" ref={el}>
      <button type="button" className="link" onClick={() => closeTaskPast()}>
        <Icon name="back" />
        {s.past.toTask}
      </button>
      <h3>{s.past.title}</h3>
      <p>{t.title}</p>
      {lines &&
        [...days_].map(([day, list]) => (
          <section key={day}>
            <h4>{s.date.day(days(list[0]!.at), dateOf(list[0]!.at))}</h4>
            <ol className="r3-log">
              {list.map((line) => (
                <Row key={line.id} line={line} first={line === first} doc={doc!} now={got!.versions[0]?.id} />
              ))}
            </ol>
          </section>
        ))}
    </div>
  );
}
