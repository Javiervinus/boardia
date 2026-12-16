import { daysBetween, longDay, lateText, parseDue, weekdayOf, type Task } from '@task-board/core';
import { useLayoutEffect, useRef, useState } from 'react';
import { lifeProjects, waitOf, where } from '../derive.ts';
import { Icon } from '../icons.tsx';
import {
  addLife,
  arrive,
  blockRows,
  byAgent,
  CURVE,
  doneTasks,
  going,
  groups,
  hideKey,
  homeProject,
  lifeMenu,
  lifeTasks,
  near,
  openLife,
  openTasks,
  saveWhy,
  setHide,
  stateLine,
  tick,
  today,
  urgent,
} from '../life.ts';
import { reduced } from '../motion.ts';
import { S, update } from '../store.ts';
import { s } from '../strings/index.ts';
import { ago, since } from '../words.ts';
import { Dot } from './Pieces.tsx';

/** Something that appears comes in from a little off: the date chip, the hour, the line about the agents. */
function usePop<T extends HTMLElement>(on: string | boolean, from: Keyframe, duration: number) {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    if (on && ref.current && !reduced()) ref.current.animate([from, { opacity: 1, transform: 'none' }], { duration, easing: CURVE });
    // Only when it appears.
  }, [on]);
  return ref;
}

/** A small calendar sheet: the weekday on top and the day below; past two weeks, or a week late, the month on top. */
function Chip({ t, day }: { t: Task; day: string }) {
  if (!t.due_date)
    return (
      <span className="v-chip none" aria-hidden="true">
        <Icon name="date" />
      </span>
    );
  const n = daysBetween(day, t.due_date);
  const far = n > 13 || n < -6;
  const open = t.category !== 'done';
  const [, month, date] = t.due_date.split('-').map(Number) as [number, number, number];
  return (
    <span className={`v-chip${open && n < 0 ? ' late' : open && n === 0 ? ' now' : ''}`} aria-hidden="true">
      <small>{far ? s.life.chipMonth(month - 1) : s.life.chipTop(weekdayOf(t.due_date))}</small>
      <b className="num">{date}</b>
    </span>
  );
}

/** How a date reads before saving: «Hoy», «Mañana», «mar 15 dic». */
export function chipText(due: string, day: string): string {
  const n = daysBetween(day, due);
  const [, month, date] = due.split('-').map(Number) as [number, number, number];
  return n === 0 ? s.life.today : n === 1 ? s.life.tomorrow : s.life.shortDay(weekdayOf(due), date, month - 1);
}

function Why({ id }: { id: string }) {
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => input.current?.focus({ preventScroll: true }), []);
  const back = () => document.querySelector<HTMLElement>(`.v-row[data-vid="${id}"] .v-tick`)?.focus();
  return (
    <span className="v-m">
      <input
        ref={input}
        className="v-why"
        name="why"
        placeholder={s.life.asking}
        aria-label={s.life.askingLabel}
        autoComplete="off"
        maxLength={60}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || (e.key !== 'Enter' && e.key !== 'Escape')) return;
          e.preventDefault();
          e.stopPropagation();
          if (e.key === 'Escape') {
            update(() => (S.life.asking = null));
            return back();
          }
          saveWhy(id, e.currentTarget.value);
        }}
        onBlur={(e) => {
          const box = e.currentTarget;
          setTimeout(() => S.life.asking === id && document.activeElement !== box && document.hasFocus() && update(() => (S.life.asking = null)), 120);
        }}
      />
    </span>
  );
}

/** The line under the title: what it waits for, that it is late, or who wrote it. */
function Meta({ t, day }: { t: Task; day: string }) {
  if (S.life.asking === t.id) return <Why id={t.id} />;
  if (t.category === 'done') return null;
  if (t.block)
    return (
      <span className="v-m">
        <Icon name="block" />
        <span>{s.life.waitSince(waitOf(t), since(t.block.since))}</span>
      </span>
    );
  if (t.due_date && t.due_date < day)
    return (
      <span className="v-m late">
        <span>{lateText(t.due_date, day)}</span>
      </span>
    );
  if (byAgent(t))
    return (
      <span className="v-m">
        <Icon name="agent" />
        <span>{s.life.by(t.created_by.name, ago(t.created_at))}</span>
      </span>
    );
  return null;
}

const say = (t: Task, day: string): string => {
  if (!t.due_date) return s.life.dueSay('none', 0, '');
  const n = daysBetween(day, t.due_date);
  const when = t.category === 'done' ? 'past' : n < 0 ? 'late' : n === 0 ? 'today' : 'ahead';
  return s.life.dueSay(when, weekdayOf(t.due_date), longDay(t.due_date, day));
};

/** One row: the circle, the date sheet, the title and its line, the project when it is not the first one, and «…». */
function Row({ t, day }: { t: Task; day: string }) {
  const done = t.category === 'done';
  const leaving = going.has(t.id);
  const home = homeProject()?.project.id;
  const project = t.project_id === home ? '' : (lifeProjects().find((p) => p.project.id === t.project_id)?.project.name ?? '');
  return (
    <li className={`v-row${done ? ' done' : ''}${leaving ? ' going' : ''}`} data-vid={t.id}>
      <button type="button" className="v-tick" role="checkbox" aria-checked={done || leaving} aria-label={t.title} title={done ? s.life.reopen : s.life.done} onClick={(e) => void tick(t.id, e.currentTarget)}>
        <Icon name={done || leaving ? 'done' : t.category === 'doing' ? 'doing' : 'todo'} />
      </button>
      <Chip t={t} day={day} />
      <span className="v-txt">
        <span className="v-t">
          {t.title}
          {S.marks.has(t.id) && <Dot />}
        </span>
        <span className="sr">
          , {say(t, day)}
          {t.category === 'doing' ? s.life.doing : ''}
        </span>
        <Meta t={t} day={day} />
      </span>
      <span className="v-p">{project}</span>
      <button type="button" className="v-dots" aria-label={s.life.optionsOf(t.title)} aria-haspopup="menu" title={s.life.options} onClick={(e) => lifeMenu(t.id, e.currentTarget.getBoundingClientRect(), true)}>
        <Icon name="more" />
      </button>
    </li>
  );
}

/** «Qué hay que hacer y para cuándo». The date in words leaves the title and shows as a chip before saving. */
const agentsRead = () => lifeProjects().some((p) => S.spaces.find((x) => x.id === p.project.space_id)?.agents_can_read !== false);

function Capture({ from }: { from: 'home' | 'page' }) {
  const [text, setText] = useState('');
  const [drop, setDrop] = useState<string | null>(null);
  const [warn, setWarn] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const day = today();
  const read = parseDue(text, day, drop ?? undefined);
  const due = read.due_date;
  const chip = usePop<HTMLSpanElement>(due ?? '', { opacity: 0, transform: 'scale(.9)' }, 140);
  const hour = usePop<HTMLParagraphElement>(read.has_time, { opacity: 0, transform: 'translateY(-3px)' }, 160);
  // Only true while agents read Vida: a space closed to them has nothing to warn about.
  const told = warn && !S.life.warned && agentsRead();
  const note = usePop<HTMLParagraphElement>(told, { opacity: 0, transform: 'translateY(-3px)' }, 160);
  const warnId = `v-warn-${from}`;
  const clear = () => {
    setText('');
    setDrop(null);
  };
  return (
    <div className="v-cap">
      <div className="v-add">
        <span className="v-plus" aria-hidden="true">
          <Icon name="plus" />
        </span>
        <input
          ref={input}
          className="v-in"
          name="life"
          value={text}
          placeholder={s.life.capture}
          aria-label={s.life.captureLabel}
          aria-describedby={told ? warnId : undefined}
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="done"
          maxLength={200}
          onFocus={() => setWarn(true)}
          onBlur={() => setTimeout(() => document.activeElement !== input.current && !input.current?.value && setWarn(false), 120)}
          onChange={(e) => {
            const value = e.target.value;
            setText(value);
            if (drop && !value.includes(drop)) setDrop(null);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              return text ? clear() : e.currentTarget.blur();
            }
            if (e.key !== 'Enter') return;
            e.preventDefault();
            e.stopPropagation();
            if (!text.trim()) return;
            const [said, skipped] = [text, drop];
            clear();
            void addLife(said, skipped, from).then((ok) => {
              // Nothing was saved: what he wrote comes back.
              if (!ok && input.current && !input.current.value) {
                setText(said);
                setDrop(skipped);
              }
            });
          }}
        />
        {due && (
          <span className="v-when" ref={chip}>
            <Icon name="date" />
            <span>{chipText(due, day)}</span>
            <button
              type="button"
              aria-label={s.life.noDateOf(chipText(due, day))}
              title={s.life.noDate}
              onClick={() => {
                setDrop(read.phrase);
                input.current?.focus();
              }}
            >
              <Icon name="x" />
            </button>
          </span>
        )}
      </div>
      {read.has_time && (
        <p className="v-hour" ref={hour}>
          <Icon name="clock" />
          <span>{s.life.hour}</span>
        </p>
      )}
      {told && (
        <p className="v-warn" id={warnId} ref={note}>
          <Icon name="agent" />
          <span>{s.life.warn}</span>
        </p>
      )}
    </div>
  );
}

function State({ home }: { home: boolean }) {
  const line = stateLine(home);
  if (!line) return null;
  return line.bold ? (
    <p className="v-all">
      <b>{line.bold}</b>
      {line.text}
    </p>
  ) : (
    <p className="v-none">{line.text}</p>
  );
}

function Eye() {
  return (
    <button type="button" className="v-eye" data-life="hide" aria-label={s.life.hide} title={s.life.withKey(s.life.hide, hideKey())} onClick={() => setHide(true)}>
      <Icon name="eye" />
    </button>
  );
}

/**
 * A row that appears by itself opens its place: what an agent wrote, or what came back with «Deshacer». Not the first
 * time the board arrives, and not a whole board at once.
 */
let shown: Set<string> | null = null;
function useArrivals() {
  useLayoutEffect(() => {
    if (S.mode !== 'ready') return;
    const now = new Set(lifeTasks().filter((t) => t.category !== 'done').map((t) => t.id));
    const fresh = shown ? [...now].filter((id) => !shown!.has(id)) : [];
    shown = now;
    if (!S.life.hide && fresh.length <= 3) for (const id of fresh) arrive(id);
  });
}

/** In «Cómo va», the block; anywhere else, one row in the same place. Hidden, one line without a count. */
export function LifeSection() {
  useArrivals();
  const at = where();
  if (at === 'blank' || !lifeProjects().length) return null;
  const home = at === 'home';
  const hidden = S.life.hide;
  const mode = hidden ? (home ? 'off' : 'navoff') : home ? 'home' : 'nav';
  const list = near();
  if (home && S.q.trim() && (hidden || !list.length)) return null;
  const day = today();
  const key = hideKey();
  const rows = blockRows();
  const more = openTasks().length - rows.length;
  const n = urgent();
  return (
    <div className="v-sec" role="region" aria-label={s.life.name} data-mode={mode}>
      {mode === 'home' && (
        <>
          <div className="v-head">
            <span className="v-hic" aria-hidden="true">
              <Icon name="date" />
            </span>
            <h2 className="v-h">
              <button type="button" className="v-title" title={s.life.open} onClick={() => openLife()}>
                {s.life.name}
                <Icon name="next" />
              </button>
            </h2>
            <span className="v-grow" />
            <Eye />
          </div>
          <div className="v-body">
            <Capture from="home" />
            <State home />
            {rows.length > 0 && (
              <ul className="v-list">
                {rows.map((t) => (
                  <Row key={t.id} t={t} day={day} />
                ))}
              </ul>
            )}
            {more > 0 && !S.q.trim() && (
              <div className="v-more">
                <button type="button" onClick={() => openLife()}>
                  {s.life.more(more)}
                  <Icon name="next" />
                </button>
              </div>
            )}
          </div>
        </>
      )}
      {mode === 'off' && (
        <p className="v-off">
          <span className="v-off-t">
            <Icon name="unseen" />
            {s.life.hidden}
          </span>
          <button type="button" data-life="show" aria-label={s.life.show} title={s.life.withKey(s.life.show, key)} onClick={() => setHide(false)}>
            {s.life.showShort}
          </button>
        </p>
      )}
      {mode === 'navoff' && (
        <button type="button" className="v-side off" data-life="show" aria-label={s.life.show} title={s.life.withKey(s.life.show, key)} onClick={() => setHide(false)}>
          <span className="v-tile">
            <Icon name="unseen" />
          </span>
          <span className="v-sn">{s.life.hidden}</span>
        </button>
      )}
      {mode === 'nav' && (
        <button type="button" className="v-side" aria-current={at === 'life' ? 'page' : undefined} title={s.life.name} onClick={() => openLife()}>
          <span className="v-tile">
            <Icon name="date" />
          </span>
          <span className="v-sn">{s.life.name}</span>
          <span className="v-sc num">
            {n > 0 && (
              <>
                <span className="sr">{s.life.urgent}</span>
                {n}
              </>
            )}
          </span>
        </button>
      )}
    </div>
  );
}

/** The page: the whole list, by date. */
export function LifePage() {
  const day = today();
  const done = doneTasks();
  return (
    <div className="v-page">
      <header className="v-top">
        <div>
          <h1 tabIndex={-1}>{s.life.name}</h1>
          <p className="v-sub">{s.life.sub(lifeProjects().map((p) => p.project.name))}</p>
        </div>
        <span className="v-grow" />
        <div className="v-acts">
          <Eye />
        </div>
      </header>
      <Capture from="page" />
      <State home={false} />
      <div className="v-groups">
        {groups().map(({ group, tasks }) => (
          <div key={group} className="v-g" data-g={group}>
            <h3 className="v-gh">
              {s.life.groups[group]}
              <span className="num">{tasks.length}</span>
            </h3>
            <ul className="v-list">
              {tasks.map((t) => (
                <Row key={t.id} t={t} day={day} />
              ))}
            </ul>
          </div>
        ))}
        {done.length > 0 && (
          <div className="v-g v-gdone" data-g="done">
            <h3 className="v-gh">
              <button type="button" aria-expanded={S.life.done} onClick={() => update(() => (S.life.done = !S.life.done))}>
                <Icon name="down" className="ch" />
                {s.life.groups.done}
                <span className="num">{done.length}</span>
              </button>
            </h3>
            {S.life.done && (
              <ul className="v-list">
                {done.map((t) => (
                  <Row key={t.id} t={t} day={day} />
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

