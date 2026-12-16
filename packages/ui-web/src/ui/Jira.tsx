import type { JiraItem, Task } from '@task-board/core';
import { SPRING } from '@task-board/tokens';
import { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { pick } from '../actions.ts';
import { external, hit, inPick, jiraItemOf, kidsOf, onlyJira, sprintOf, taskOf, viewOf } from '../derive.ts';
import { openCard } from '../detail.ts';
import { Icon, type IconName } from '../icons.tsx';
import { ageClass, daysIn, laneColumns, tintOf, type Lanes } from '../lane.ts';
import { movingTo } from '../jiraMove.ts';
import { flip, reduced } from '../motion.ts';
import { S, without } from '../store.ts';
import { point } from '../menu.ts';
import { beginSize, endSize, headDown, moveSize, panelMenu, resetHeight, setFolded, setFull, sizeTo, sizeValue, STEP, stepSize } from '../panel.ts';
import { s } from '../strings/index.ts';
import { readJira } from '../sync.ts';
import { atTime, dateOf, days, initials } from '../words.ts';
import { Dot, Logo } from './Pieces.tsx';

const MINUTE = 60_000;

/** Reads Jira again every minute while the window is seen. A key that Jira refused waits for another one. */
export function useJiraRead(): void {
  const [, tick] = useReducer((n: number) => n + 1, 0);
  const linked = !!S.jira;
  useEffect(() => {
    if (!linked) return;
    let busy = false;
    const look = () => {
      tick();
      if (busy || document.hidden || S.jira?.error === 'key' || Date.now() - Date.parse(S.jira?.read_at ?? '') <= MINUTE) return;
      busy = true;
      void readJira().finally(() => (busy = false));
    };
    look();
    const timer = setInterval(look, MINUTE);
    document.addEventListener('visibilitychange', look);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', look);
    };
  }, [linked]);
}

/** «Leído hace 4 min», or the day and hour when it is older than an hour. */
export const readText = (at: string): string => {
  const minutes = Math.floor((Date.now() - Date.parse(at)) / MINUTE);
  return s.jira.seen(minutes < 60 ? minutes : null, atTime(at));
};
/** «Jira no responde. Esto es de ayer a las 18:40». */
export const downText = (): string => {
  const since = s.jira.since(atTime(S.jira!.read_at));
  return S.jira!.error === 'key' ? s.jira.keyDown(since) : s.jira.down(since);
};
/** «Sprint 42, termina el viernes». */
export const sprintText = (sprint: { name: string; ends_at: string | null }): string =>
  sprint.ends_at ? s.jira.sprint(sprint.name, s.jira.ends(-days(sprint.ends_at) || 0, dateOf(sprint.ends_at))) : sprint.name;

/** Who has it, as Jira names the person. He is «Tú», with his initial. */
export function Avatar({ item, size = 18, say = true }: { item: Pick<JiraItem, 'assignee' | 'mine'>; size?: number; say?: boolean }) {
  if (!item.assignee && !item.mine) return null;
  const name = item.mine ? s.jira.you : item.assignee!;
  const tint = item.mine ? 'me' : tintOf(name, S.jira);
  const letters = item.mine ? (S.me?.name ?? name).trim().charAt(0).toUpperCase() : initials(name);
  const label = say ? { title: item.mine ? s.jira.you : name, role: 'img', 'aria-label': s.jira.by(name) } : { 'aria-hidden': true as const };
  return (
    <span className={`j-av t-${tint}`} style={{ '--z': `${size}px` } as React.CSSProperties} {...label}>
      {letters}
    </span>
  );
}

const TYPES: Partial<Record<JiraItem['type']['kind'], [string, IconName]>> = { bug: ['bug', 'jbug'], sub: ['sub', 'jsub'] };
export function TypeIcon({ item }: { item: Pick<JiraItem, 'type'> }) {
  const [kind, icon] = TYPES[item.type.kind] ?? ['task', 'task'];
  return (
    <span className={`j-ty ${kind}`} title={item.type.name} role="img" aria-label={item.type.name}>
      <Icon name={icon} />
    </span>
  );
}

/** Days in its column: grey, amber from three, red from ten. A task that is done says nothing. While Jira moves it, a small turning circle. */
export function Age({ item, column, long }: { item: JiraItem; column: string; long?: boolean }) {
  if (item.category === 'done') return null;
  const n = daysIn(item);
  return (
    <span className={`j-age ${ageClass(n)}`.trim()} title={s.jira.inColumn(column, n)}>
      {movingTo(item.key) ? <i className="j-spin" aria-hidden="true" /> : <Icon name="clock2" />}
      {long ? s.jira.inHere(n) : s.jira.days(n)}
    </span>
  );
}

/** «PR 211, integrado», «Rama creada, sin PR» or «Sin rama ni PR». */
export const prText = (item: Pick<JiraItem, 'code'>): string => {
  const { code } = item;
  if (!code || (!code.pr && !code.branch)) return s.jira.noCode;
  return code.pr ? s.jira.pr(code.pr.number, code.pr.state) : s.jira.branch;
};
export function PrIcon({ item }: { item: Pick<JiraItem, 'code'> }) {
  const { code } = item;
  if (!code || (!code.pr && !code.branch)) return null;
  const state = code.pr?.state ?? 'branch';
  const text = prText(item);
  return (
    <span className={`j-pr ${state}`} title={text} role="img" aria-label={text}>
      <Icon name={state === 'merged' ? 'merged' : state === 'branch' ? 'branch' : 'pr'} />
    </span>
  );
}

/** The tasks the lane shows: the ones of the sprint, with a search that also finds the parent or a subtask. */
export function laneTasks(): Task[] {
  const { jira } = S;
  if (!jira || !inPick(jira.project_id)) return [];
  const sprints = jira.sprints.length > 0;
  return [...S.tasks.values()].filter(
    (t) =>
      external(t) &&
      t.project_id === jira.project_id &&
      !!jiraItemOf(t) &&
      (!sprints || !!sprintOf(t)) &&
      (hit(t) || (!!t.parent && hit(taskOf(t.parent.id) ?? t)) || kidsOf(t.id).some(hit)),
  );
}

interface Row {
  /** The parent task; null for «Otras tareas». */
  top: Task | null;
  cards: Task[];
}
/** One row per parent task, the way Jira groups them; the tasks without a parent go together at the end. */
export function laneRows(list: Task[]): Row[] {
  const ids = new Set(list.map((t) => t.id));
  const rows: Row[] = list.filter((t) => !t.parent && kidsOf(t.id).length).map((t) => ({ top: t, cards: kidsOf(t.id).filter((x) => ids.has(x.id)) }));
  const loose = list.filter((t) => !t.parent && !kidsOf(t.id).length);
  if (loose.length) rows.push({ top: null, cards: loose });
  return rows;
}

function LaneCard({ task: t, item, lanes }: { task: Task; item: JiraItem; lanes: Lanes }) {
  const column = lanes.columns[lanes.at(item)]?.name ?? item.status;
  const done = item.category === 'done';
  const name = ['card', 'j-card', done && 'j-done', movingTo(item.key) && 'j-pend', S.open === t.id && 'is-open', S.marks.has(t.id) && 'new'].filter(Boolean).join(' ');
  const by = item.mine ? s.jira.you : (item.assignee ?? s.jira.nobody);
  const code = item.code && (item.code.pr || item.code.branch) ? prText(item) : '';
  return (
    <li className={name} data-id={t.id} role="button" tabIndex={-1} aria-label={s.jira.card(t.key, t.title, done ? column : `${column}, ${s.jira.there(daysIn(item))}`, code, by)}>
      <div className="c-title">
        {t.title}
        {S.marks.has(t.id) && <Dot />}
      </div>
      <div className="j-m">
        <span className="j-id">
          <TypeIcon item={item} />
        </span>
        <span className="j-rt">
          {done && (
            <span className="j-ok" title={s.jira.isDone}>
              <Icon name="done" />
            </span>
          )}
          <Age item={item} column={column} />
          <PrIcon item={item} />
          <Avatar item={item} />
        </span>
      </div>
    </li>
  );
}

/** Where there is more (to the side or below), the edge fades, so it reads as more and not as a cut name or card. */
function edge(el: HTMLElement): void {
  const right = el.scrollWidth - el.clientWidth - el.scrollLeft > 2;
  const left = el.scrollLeft > 2;
  const below = el.scrollHeight - el.clientHeight - el.scrollTop > 2;
  el.style.setProperty('--r', right ? '44px' : '0px');
  el.style.setProperty('--l', left ? '28px' : '0px');
  el.style.setProperty('--b', below ? '28px' : '0px');
}

const ICONS = { todo: 'todo', doing: 'doing', done: 'done' } as const;

/** The lane is on the board: Jira is linked and its project has tasks to show. */
export const laneShown = (): boolean => !!S.jira && !!viewOf(S.jira.project_id) && laneTasks().length > 0;
/** On the board as a panel of the window. With «Ver solo» on the Jira project it is the board, and it has no divider, grip or full. */
export const lanePanel = (): boolean => laneShown() && !onlyJira();

/** The divider between the block and his tasks: dragged, or with the keys of a divider of a window. */
function Divider({ name }: { name: string }) {
  const { now, text } = sizeValue();
  const grow = S.lane.place === 'bottom' ? 'ArrowUp' : 'ArrowDown';
  const shrink = S.lane.place === 'bottom' ? 'ArrowDown' : 'ArrowUp';
  const keys = (e: React.KeyboardEvent) => {
    const run = { [grow]: () => stepSize(STEP), [shrink]: () => stepSize(-STEP), Home: () => sizeTo(false), End: () => sizeTo(true), Enter: () => setFolded(!S.lane.folded) }[e.key];
    if (!run || e.metaKey || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    e.stopPropagation();
    run();
  };
  return (
    <div
      className="l-div"
      role="separator"
      tabIndex={0}
      aria-orientation="horizontal"
      aria-controls="lane"
      aria-label={s.jira.panel.height(name)}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={now}
      aria-valuetext={text}
      onPointerDown={(e) => {
        if (e.button !== 0 || !e.isPrimary || !beginSize(e.clientY)) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => moveSize(e.clientY)}
      onPointerUp={endSize}
      onPointerCancel={endSize}
      onLostPointerCapture={endSize}
      onDoubleClick={resetHeight}
      onKeyDown={keys}
    >
      <i aria-hidden="true" />
    </div>
  );
}

/** The project of Jira beside his tasks, as Jira shows it: its columns, one row per parent task. It is only read here. */
export function Lane() {
  const ref = useRef<HTMLElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const [shut, setShut] = useState<ReadonlySet<string>>(new Set());
  const { jira } = S;
  const project = viewOf(jira?.project_id)?.project;
  const list = laneTasks();
  useLayoutEffect(() => {
    if (scroll.current) edge(scroll.current);
  });
  // The board narrows when a task opens beside it: the edges are measured again when its size changes.
  const shown = !!jira && !!project && list.length > 0;
  useEffect(() => {
    const el = scroll.current;
    if (!el) return;
    const look = new ResizeObserver(() => edge(el));
    look.observe(el);
    if (el.firstElementChild) look.observe(el.firstElementChild);
    return () => look.disconnect();
  }, [shown]);
  if (!jira || !project || !list.length) return null;
  const lanes = laneColumns(jira);
  const rows = laneRows(list);
  const only = onlyJira();
  const full = S.lane.full && !only;
  const fold = S.lane.folded && !full;
  const sprint = jira.sprints[0];
  const leaves = rows.flatMap((r) => r.cards);
  const items = new Map(list.map((t) => [t.id, jiraItemOf(t)!]));
  const p = s.jira.panel;
  const height = S.lane.height === null ? undefined : `${(S.lane.height * 100).toFixed(3)}%`;

  const shutRow = (id: string, button: HTMLElement) => {
    const go = () => flushSync(() => setShut((was) => (was.has(id) ? without(was, id) : new Set([...was, id]))));
    if (reduced()) go();
    else flip([...document.querySelectorAll<HTMLElement>('#board .lane .card, #board .l-sw')], go, { spring: SPRING.quick });
    if (!button.isConnected) document.querySelector<HTMLElement>(`#board .l-tog[data-row="${id}"]`)?.focus({ preventScroll: true });
  };
  const more = (e: React.MouseEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    panelMenu({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
  };
  // The header is where he takes the block: carried past 4 px, twice to see it whole, and its menu with the right button.
  const head = only
    ? {}
    : {
        onPointerDown: (e: React.PointerEvent) => headDown(e.nativeEvent),
        onDoubleClick: (e: React.MouseEvent) => {
          if (!(e.target as Element).closest('button')) setFull(!S.lane.full);
        },
        onContextMenu: (e: React.MouseEvent) => {
          e.preventDefault();
          e.stopPropagation();
          panelMenu(point(e.clientX, e.clientY));
        },
      };

  return (
    <>
      {!only && !full && <Divider name={project.name} />}
      <section ref={ref} id="lane" className={fold ? 'lane shut' : 'lane'} style={height ? ({ '--lh': height } as React.CSSProperties) : undefined} aria-label={s.jira.lane(project.name)}>
        <header className="l-head" {...head}>
          {!only && !full && (
            <span className="l-grip" aria-hidden="true">
              <Icon name="grab" />
            </span>
          )}
          {!full && (
            <button type="button" className="l-fold" aria-expanded={!fold} aria-controls="lane-body" aria-label={s.jira.fold(fold, project.name)} onClick={() => setFolded(!S.lane.folded)}>
              <Icon name="down" />
            </button>
          )}
          {only ? (
            <button type="button" className="l-name" aria-pressed title={s.jira.every} onClick={() => pick([])}>
              <Logo project={project} size={18} />
              <b>{project.name}</b>
            </button>
          ) : (
            <span className="l-name l-nm">
              <Logo project={project} size={18} />
              <b>{project.name}</b>
            </span>
          )}
          {sprint && <span className="l-sp">{sprintText(sprint)}</span>}
          {jira.error && (
            <span className="warn">
              <Icon name="alert" />
              {downText()}
            </span>
          )}
          <span className="grow" />
          {jira.writes ? (
            <span className="j-ro">{readText(jira.read_at)}</span>
          ) : (
            <span className="j-ro">
              <Icon name="lock" />
              {s.jira.lock}
            </span>
          )}
          {!only && (
            <span className="l-tools">
              {full ? (
                <button type="button" className="l-btn l-back" data-tool="full" title={p.backHint} aria-keyshortcuts="Escape" onClick={() => setFull(false)}>
                  <Icon name="collapse" />
                  <span>{p.back}</span>
                </button>
              ) : (
                <button type="button" className="l-btn" data-tool="full" aria-label={p.full} title={p.full} onClick={() => setFull(true)}>
                  <Icon name="expand" />
                </button>
              )}
              <button type="button" className="l-btn" data-tool="more" aria-label={p.more(project.name)} aria-haspopup="menu" title={p.more(project.name)} onClick={more}>
                <Icon name="more" />
              </button>
            </span>
          )}
        </header>
        <div ref={scroll} id="lane-body" className="l-scroll" inert={fold} onScroll={(e) => edge(e.currentTarget)}>
          <div className="l-grid" style={{ gridTemplateColumns: `repeat(${lanes.columns.length}, minmax(var(--jw), 1fr))` }}>
            {lanes.columns.map((c, i) => (
              <div key={`h${i}`} className={i === lanes.columns.length - 1 ? 'l-hd last' : 'l-hd'} role="columnheader">
                <Icon name={ICONS[c.category]} />
                <span>{c.name}</span>
                <span className="num">{leaves.filter((t) => lanes.at(items.get(t.id)!) === i).length}</span>
              </div>
            ))}
            {rows.flatMap((row, k) => {
              const id = row.top?.id ?? 'loose';
              const closed = shut.has(id);
              const top = row.top && jiraItemOf(row.top);
              const kids = row.top ? kidsOf(row.top.id) : [];
              const title = row.top ? row.top.title : s.jira.othersLow;
              return [
                <div key={`r${id}`} className="l-sw" data-sw={k} role="rowheader">
                  <div className="l-swi">
                    <button type="button" className="l-tog" data-row={id} aria-expanded={!closed} aria-label={s.jira.row(closed, title)} onClick={(e) => shutRow(id, e.currentTarget)}>
                      <Icon name="down" />
                    </button>
                    {row.top ? (
                      <>
                        <button type="button" className="l-swt" data-open={row.top.id} onClick={(e) => openCard(row.top!.id, { source: e.currentTarget })}>
                          {top && <TypeIcon item={top} />}
                          <span className="num">{row.top.key}</span>
                          <b>{row.top.title}</b>
                        </button>
                        {top && <span>{lanes.columns[lanes.at(top)]?.name ?? top.status}</span>}
                        <span className="num">{s.jira.ready(kids.filter((x) => x.category === 'done').length, kids.length)}</span>
                        {top && <Avatar item={top} />}
                      </>
                    ) : (
                      <>
                        <b className="l-swo">{s.jira.others}</b>
                        <span className="num">{row.cards.length}</span>
                      </>
                    )}
                  </div>
                </div>,
                ...lanes.columns.map((c, i) => (
                  <ul key={`c${id}|${i}`} className="l-cell" data-sw={k} data-c={i} aria-label={c.name} hidden={closed}>
                    {!closed &&
                      row.cards
                        .filter((t) => lanes.at(items.get(t.id)!) === i)
                        .map((t) => <LaneCard key={t.id} task={t} item={items.get(t.id)!} lanes={lanes} />)}
                  </ul>
                )),
              ];
            })}
          </div>
        </div>
      </section>
      {!only && <i className="l-drop" aria-hidden="true" />}
    </>
  );
}
