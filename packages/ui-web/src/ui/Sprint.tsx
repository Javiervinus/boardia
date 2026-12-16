import type { JiraState, Task } from '@task-board/core';
import { Fragment, useState } from 'react';
import { openInJira } from '../actions.ts';
import { doneOf, jiraItemOf, jiraMine, jiraTops, kidsOf, opened, sprintOf } from '../derive.ts';
import { openCard } from '../detail.ts';
import { Icon } from '../icons.tsx';
import { openSettings } from '../settings.ts';
import { S } from '../store.ts';
import { s } from '../strings/index.ts';
import { laneColumns, type Lanes } from '../lane.ts';
import { atTime, dateOf, days, dueText } from '../words.ts';
import { Age, PrIcon, readText, TypeIcon } from './Jira.tsx';
import { stateIcon } from './Pieces.tsx';

function Row({ task: t }: { task: Task }) {
  const [shut, setShut] = useState(false);
  const kids = kidsOf(t.id);
  const mine = s.jira.mine(...doneOf(t.id));
  return (
    <li className={`sp ${t.category}`}>
      <div>
        <button type="button" className="sp-t" data-open={t.id} onClick={(e) => openCard(t.id, { source: e.currentTarget })}>
          <Icon name={stateIcon(t)} />
          <span>
            {t.title}
            {t.due_date && opened(t) && <small className={days(t.due_date) > 0 ? 'late' : ''}>{dueText(t.due_date)}</small>}
            {t.external_parent_key && !t.parent && <small>{s.jira.partOf(t.external_parent_key)}</small>}
          </span>
        </button>
        {kids.length > 0 && (
          <button type="button" className="sp-n num" aria-expanded={!shut} aria-label={s.board.subtasksDone(mine)} onClick={() => setShut(!shut)}>
            {mine}
            <Icon name="down" />
          </button>
        )}
        <button type="button" className="sp-k num" aria-label={s.jira.openKey(t.key)} title={s.jira.open} onClick={() => openInJira(t.id)}>
          {t.key}
          <Icon name="out" />
        </button>
      </div>
      {kids.length > 0 && !shut && <Rows list={kids} />}
    </li>
  );
}
const Rows = ({ list }: { list: Task[] }) => (
  <ul>
    {list.map((t) => (
      <Row key={t.id} task={t} />
    ))}
  </ul>
);

function Read({ jira }: { jira: JiraState }) {
  const since = s.jira.since(atTime(jira.read_at));
  return (
    <span className={jira.error ? 'sp-read warn' : 'sp-read'}>
      {jira.error ? <Icon name="alert" /> : !jira.writes && <Icon name="lock" />}
      <span>{jira.error === 'key' ? s.jira.keyDown(since) : jira.error ? `${s.jira.down(since)}. ${s.jira.again}` : jira.writes ? readText(jira.read_at) : `${s.jira.lock}. ${readText(jira.read_at)}`}</span>
      {jira.error === 'key' && (
        <button type="button" className="link" onClick={() => openSettings('links')}>
          {s.jira.changeKey}
        </button>
      )}
    </span>
  );
}

/** One of his tasks in its Jira column: its days there and its code. */
function JiraRow({ task: t, lanes }: { task: Task; lanes: Lanes }) {
  const item = jiraItemOf(t)!;
  const column = lanes.columns[lanes.at(item)]?.name ?? item.status;
  return (
    <li className="sp j-row">
      <button type="button" className="j-rb" data-open={t.id} onClick={(e) => openCard(t.id, { source: e.currentTarget })}>
        <TypeIcon item={item} />
        <span className="t">
          <b>{t.title}</b>
          <small>{t.external_parent_key ? s.jira.partOfKey(t.external_parent_key) : t.key}</small>
          {t.due_date && opened(t) && <small className={days(t.due_date) > 0 ? 'late' : ''}>{dueText(t.due_date)}</small>}
        </span>
        <span className="j-rt">
          <Age item={item} column={column} />
          <PrIcon item={item} />
        </span>
      </button>
    </li>
  );
}

const ORDER = { done: 0, doing: 1, todo: 2, backlog: 2, canceled: 3 } as const;
/** His tasks by Jira column, in the order of the board. */
function ByColumn({ list, lanes }: { list: Task[]; lanes: Lanes }) {
  return lanes.columns.map((c, i) => {
    const here = list.filter((t) => lanes.at(jiraItemOf(t)!) === i);
    return (
      here.length > 0 && (
        <Fragment key={i}>
          <h4 className="j-gh">
            <Icon name={c.category} />
            {c.name}
            <span className="num">{here.length}</span>
          </h4>
          <ul className="j-rows">
            {here.map((t) => (
              <JiraRow key={t.id} task={t} lanes={lanes} />
            ))}
          </ul>
        </Fragment>
      )
    );
  });
}

/** What he has in Jira for now, on the page of its project. It only reads. */
export function Sprint() {
  const { jira } = S;
  const [out, setOut] = useState(false);
  if (!jira)
    return (
      <section className="r4-sp sp-none">
        <h3>{s.jira.here}</h3>
        <p>{s.jira.hereHelp}</p>
        <button type="button" className="btn ink" onClick={() => openSettings('links')}>
          {s.jira.connect}
        </button>
      </section>
    );
  const all = jiraTops();
  const lanes = laneColumns(jira);
  const mine = jiraMine().filter((t) => !!jiraItemOf(t));
  const known = new Set(jira.sprints.map((x) => x.id));
  const rest = all.filter((t) => !known.has(sprintOf(t) ?? ''));
  const idle = rest.filter(opened);
  return (
    <section className="r4-sp" aria-label={s.jira.yours}>
      {jira.sprints.map((sprint, i) => {
        const list = mine.filter((t) => sprintOf(t) === sprint.id);
        const done = list.filter((t) => t.category === 'done').length;
        const ticks = list.map((t) => t.category).sort((a, b) => ORDER[a] - ORDER[b]);
        return (
          <Fragment key={sprint.id}>
            <header className="sp-top">
              <h3>{sprint.name}</h3>
              <p>
                {sprint.ends_at && s.jira.ends(-days(sprint.ends_at) || 0, dateOf(sprint.ends_at))}
                <span className="sp-bar" aria-hidden="true">
                  {ticks.map((c, n) => (
                    <i key={n} className={c === 'done' ? 'on' : c === 'doing' ? 'half' : ''} />
                  ))}
                </span>
                <span className="num">{s.jira.done(done, list.length)}</span>
              </p>
              {!i && <Read jira={jira} />}
            </header>
            <ByColumn list={list} lanes={lanes} />
          </Fragment>
        );
      })}
      {!jira.sprints.length ? (
        <>
          <header className="sp-top">
            <h3>{idle.length ? s.jira.noSprint : s.jira.nothing}</h3>
            <Read jira={jira} />
          </header>
          <ByColumn list={mine.filter(opened)} lanes={lanes} />
        </>
      ) : (
        rest.length > 0 && (
          <>
            <button type="button" className="sp-out" aria-expanded={out} onClick={() => setOut(!out)}>
              <Icon name="down" />
              {s.jira.out}
              <span className="num">{rest.length}</span>
            </button>
            {out && (
              <div className="sp-rest">
                <Rows list={rest} />
              </div>
            )}
          </>
        )
      )}
    </section>
  );
}
