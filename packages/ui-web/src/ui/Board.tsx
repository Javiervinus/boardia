import type { Task } from '@task-board/core';
import { Fragment } from 'react';
import { go, pick } from '../actions.ts';
import { blocked, columns, external, halves, hit, inColumn, inPick, isOld, jiraItemOf, jiraMine, lastOf, leftState, leftText, match, newsOf, viewOf, waitOf } from '../derive.ts';
import { openCard } from '../detail.ts';
import { Icon } from '../icons.tsx';
import { S, update } from '../store.ts';
import { s } from '../strings/index.ts';
import { daysIn, laneColumns } from '../lane.ts';
import { days, keepKeys, since } from '../words.ts';
import { Lane, lanePanel } from './Jira.tsx';
import { Card, cardData, Dot, Logo, stateIcon, Swap } from './Pieces.tsx';

function InkItem({ task: t, first }: { task: Task; first: boolean }) {
  const left = leftText(leftState(t), t);
  const project = viewOf(t.project_id)?.project;
  return (
    <li className={first ? 'ink-item first' : 'ink-item'} data-id={t.id} role="button" tabIndex={-1}>
      {project && <Logo project={project} size={first ? 36 : 24} />}
      <div>
        <div className="i-title">
          {t.title}
          {S.marks.has(t.id) && <Dot />}
        </div>
        {blocked(t) ? (
          <>
            <p>
              <Icon name="block" />
              {keepKeys(waitOf(t))}
            </p>
            <small>{s.ink.blocked(since(t.block!.since))}</small>
          </>
        ) : (
          <>
            <p className={left.none ? 'none' : ''}>{left.text}</p>
            <small>{left.by || left.extra}</small>
            {left.by && left.extra && <small>{left.extra}</small>}
          </>
        )}
      </div>
    </li>
  );
}

/** His tasks moving in Jira, the newest move first. */
export const inJira = (): Task[] =>
  !S.jira
    ? []
    : jiraMine()
        .filter((t) => t.project_id === S.jira!.project_id && t.category === 'doing' && hit(t) && inPick(t.project_id))
        .sort((a, b) => daysIn(jiraItemOf(a)!) - daysIn(jiraItemOf(b)!));

/** What is moving in Jira is one entry, with its tasks one per line. Its own work keeps the first place. */
function InkGroup({ list, first }: { list: Task[]; first: boolean }) {
  const project = viewOf(S.jira!.project_id)?.project;
  const lanes = laneColumns(S.jira!);
  const n = first ? 4 : 3;
  const more = list.length - n;
  const quiet = jiraQuiet();
  const name = project ? s.jira.moving(project.name) : '';
  return (
    <li className={first ? 'ink-item j-group first' : 'ink-item j-group'} role="group" aria-label={name}>
      {project && <Logo project={project} size={first ? 36 : 24} />}
      <div>
        <div className="i-title">{name}</div>
        <ul className="j-gl">
          {list.slice(0, n).map((t) => {
            const item = jiraItemOf(t)!;
            return (
              <li key={t.id}>
                <button type="button" data-open={t.id} title={t.title} onClick={(e) => openCard(t.id, { source: e.currentTarget })}>
                  <span>{t.title}</span>
                  <small>{lanes.columns[lanes.at(item)]?.name ?? item.status}</small>
                </button>
              </li>
            );
          })}
        </ul>
        <button
          type="button"
          className="j-all"
          onClick={() => {
            pick([S.jira!.project_id]);
            go('board');
          }}
        >
          {more > 0 ? s.jira.more(more) : s.jira.board}
          <Icon name="next" />
        </button>
        <small>{s.jira.change(s.date.ago(quiet))}</small>
      </div>
    </li>
  );
}

/** Days since the last move in Jira, of any task: the same date as «Se movió» in its row. */
const jiraQuiet = (): number => {
  const view = viewOf(S.jira?.project_id);
  const last = view && lastOf(view);
  return last ? days(last) : 0;
};

export function Ink() {
  const own = halves().filter((t) => hit(t) && !(external(t) && t.project_id === S.jira?.project_id));
  const jira = inJira();
  // It goes where its last move puts it, but never above his own work.
  const t = jira.length ? jiraQuiet() : 0;
  const after = own.findIndex((x) => days(newsOf(x)) > t);
  const at = after < 0 ? own.length : Math.max(own.length ? 1 : 0, after);
  const count = own.length + (jira.length ? 1 : 0);
  return (
    <aside id="ink" className={count ? '' : 'clear'}>
      <h1>
        <Swap text={count || S.q ? s.ink.title : s.ink.clear} />
      </h1>
      <ul id="ink-list">
        {own.slice(0, at).map((x, i) => (
          <InkItem key={x.id} task={x} first={!i} />
        ))}
        {jira.length > 0 && <InkGroup key="jira" list={jira} first={!at} />}
        {own.slice(at).map((x, i) => (
          <InkItem key={x.id} task={x} first={!at && !jira.length && !i} />
        ))}
      </ul>
      <p id="ink-note">{count ? '' : S.q ? s.ink.noMatch : s.ink.clearHelp}</p>
    </aside>
  );
}

export function Board() {
  const panel = lanePanel();
  return (
    <div className="sheet" data-lane={panel ? S.lane.place : undefined} data-full={panel && S.lane.full ? '' : undefined}>
      <div className="cols">
        {columns().map((c) => {
          const every = inColumn(c.id).filter(match);
          const list = every.filter((t) => !isOld(t));
          const slot = S.slot;
          // The dragged card is in the air: here there is only the space it will take.
          const cards = slot ? list.filter((t) => t.id !== slot.id) : list;
          const gap = slot?.status === c.id ? <li className="slot" style={{ height: slot.height }} /> : null;
          const older = every.length - list.length;
          return (
            <section key={c.id} className={gap ? 'col target' : 'col'} data-col={c.id}>
              <h3>
                <Icon name={stateIcon(c)} />
                {c.name}{' '}
                <span className="count num">
                  <Swap text={String(cards.length + (gap ? 1 : 0))} />
                </span>
              </h3>
              <ul data-col={c.id} aria-label={c.name}>
                {cards.map((t, i) => (
                  <Fragment key={t.id}>
                    {gap && slot!.index === i && gap}
                    <Card {...cardData(t)} />
                  </Fragment>
                ))}
                {gap && slot!.index >= cards.length && gap}
              </ul>
              <p className="col-empty">{cards.length || gap ? '' : S.filter ? s.center.noneFiltered : S.q ? s.board.noMatch : s.board.empty[c.category]}</p>
              {older > 0 && (
                <button type="button" className="older" onClick={() => update(() => (S.old = true))}>
                  {s.board.older(older)}
                </button>
              )}
            </section>
          );
        })}
      </div>
      <Lane />
    </div>
  );
}
