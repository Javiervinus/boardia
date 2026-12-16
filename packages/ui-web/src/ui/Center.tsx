import { useQuery } from '@tanstack/react-query';
import { EASE, MS } from '@task-board/tokens';
import { WEEKDAYS, whenText, type Task } from '@task-board/core';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as KeyEvent, type MouseEvent as ClickEvent, type PointerEvent as MoveEvent } from 'react';
import { flushSync } from 'react-dom';
import { resume } from '../actions.ts';
import { areaOf, backTo, canHold, chipDate, draftName, dueChoices, ends, enterKey, escKey, filterAbout, filterOf, keepDraft, lifeOpen, marks, meantDoc, mod, mount, newDraft, noteRecent, openDoc, read, remoteDoc, results, run, saveDraft, setFilter, startIn, whyMake, type CloseOptions, type Doc, type Draft, type Line, type Remote, type Sem } from '../center.ts';
import { blocked, columns, FILTERS, inboxOf, jiraItemOf, leftState, leftText, lifeProjects, missing, nameOf, onBoard, opened, taskOf, viewOf, whyOf, who } from '../derive.ts';
import { openCard } from '../detail.ts';
import { Icon } from '../icons.tsx';
import { isLife, openLife, today, unseenHere, CURVE } from '../life.ts';
import { takes } from '../list.ts';
import { showMenu } from '../menu.ts';
import { platform, type MenuItems } from '../platform/index.ts';
import { noteMiss } from '../misses.ts';
import { reduced } from '../motion.ts';
import { S, update, useBoard } from '../store.ts';
import { s } from '../strings/index.ts';
import { api, details, linked, whyRead } from '../sync.ts';
import { ago, dueText } from '../words.ts';
import { TypeIcon } from './Jira.tsx';
import { glassOff, glassOn } from './glass.ts';
import { LabelIcon, Logo, stateIcon } from './Pieces.tsx';

// Round 9c: the panel in the middle. center.ts says what it finds and does; this draws it, moves it and takes its keys.

type Mode = 'find' | 'make';
const WIDE = 1100;
const FOCUSABLE = '.cx-in, .cx-peek button, .cx-tw-go, .cx-chip, .cx-note';
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const isWide = () => (document.getElementById('window')?.offsetWidth ?? 0) >= WIDE;
const dayOf = (day: string) => new Date(`${day}T12:00`);
const late = (day: string | null | undefined) => !!day && dayOf(day) < dayOf(today());

/** What it grows out of, in the bar. */
const sourceOf = (src: 'field' | 'add' | null | undefined): HTMLElement | null =>
  src === 'field' ? (document.getElementById('search')?.closest<HTMLElement>('.search') ?? null) : src === 'add' ? document.getElementById('add') : null;
const barOf = (src: 'field' | 'add' | null | undefined): HTMLElement | null => (src === 'field' ? document.getElementById('search') : src === 'add' ? document.getElementById('add') : null);
/** Its place on the screen, when it is there. Its own `cx-src` hides it while the panel is open, so that one does not count. */
const shown = (el: Element | null): DOMRect | null => {
  if (!el?.isConnected || el.closest('[hidden]')) return null;
  const r = el.getBoundingClientRect();
  return r.width > 4 && (el.classList.contains('cx-src') || getComputedStyle(el).visibility !== 'hidden') ? r : null;
};
const restOf = (root: HTMLElement) => ['.cx-seg', '.cx-main', '.cx-foot'].flatMap((q) => [...root.querySelectorAll<HTMLElement>(`:scope > .cx-body > ${q}, :scope > .cx-body > .cx-head > ${q}`)]);
const center = (r: DOMRect) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 });

/**
 * The field (or the «+») and the panel, one into the other: the size of the glass, and the icon to its place.
 * What is drawn on the glass is cut to the same shape on every frame, so nothing shows outside it while it grows
 * or shrinks. The glass and its shadow stay out of that cut. The insets go below zero where the field sits outside
 * the panel, which WebKit and Chromium both draw.
 */
function between(root: HTMLElement, src: HTMLElement, s0: DOMRect, mode: Mode) {
  const bg = root.querySelector<HTMLElement>('.cx-bg')!;
  const body = root.querySelector<HTMLElement>('.cx-body')!;
  const head = root.querySelector<HTMLElement>('.cx-head')!;
  const p = root.getBoundingClientRect();
  const cs = getComputedStyle(bg);
  const ss = getComputedStyle(src);
  const si = src.querySelector('.i')?.getBoundingClientRect() ?? s0;
  const li = root.querySelector('.cx-lead')!.getBoundingClientRect();
  const h = head.getBoundingClientRect();
  const a = center(si);
  const b = center(li);
  head.style.transformOrigin = `${b.x - h.left}px 50%`;
  return {
    bg,
    body,
    head,
    cut: { clipPath: `inset(${s0.top - p.top}px ${p.right - s0.right}px ${p.bottom - s0.bottom}px ${s0.left - p.left}px round ${ss.borderRadius})` },
    whole: { clipPath: `inset(0px 0px 0px 0px round ${cs.borderRadius})` },
    small: { left: `${s0.left - p.left}px`, top: `${s0.top - p.top}px`, width: `${s0.width}px`, height: `${s0.height}px`, borderRadius: ss.borderRadius, backgroundColor: ss.backgroundColor, boxShadow: 'none' },
    big: { left: '0px', top: '0px', width: `${p.width}px`, height: `${p.height}px`, borderRadius: cs.borderRadius, backgroundColor: cs.backgroundColor, boxShadow: cs.boxShadow },
    away: `translate(${a.x - b.x}px,${a.y - b.y}px) scale(${mode === 'make' ? 0.6 : 0.7})`,
  };
}

function morphIn(root: HTMLElement, veil: HTMLElement | null, src: HTMLElement | null, mode: Mode): void {
  const bg = root.querySelector<HTMLElement>('.cx-bg')!;
  const head = root.querySelector<HTMLElement>('.cx-head')!;
  const rest = restOf(root);
  veil?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: reduced() ? 120 : 200, easing: 'ease-out' });
  if (reduced()) {
    for (const x of [bg, head, ...rest]) x.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 120, easing: 'linear' });
    return;
  }
  const s0 = shown(src);
  if (!src || !s0) {
    for (const x of [bg, head, ...rest]) x.animate([{ opacity: 0, transform: 'scale(.97)' }, { opacity: 1, transform: 'none' }], { duration: 240, easing: CURVE });
    return;
  }
  const m = between(root, src, s0, mode);
  m.bg.animate([m.small, m.big], { duration: 240, easing: CURVE });
  m.body.animate([m.cut, m.whole], { duration: 240, easing: CURVE });
  m.head.animate([{ transform: m.away, opacity: 0.5 }, { transform: 'none', opacity: 1 }], { duration: 240, easing: CURVE });
  for (const x of rest) x.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 140, delay: 100, easing: 'ease-out', fill: 'backwards' });
}

/** Esc or a click outside: back into the field. After an action it only fades. */
function morphOut(root: HTMLElement, veil: HTMLElement | null, src: HTMLElement | null, mode: Mode, act: boolean): number {
  const ms = reduced() ? 120 : 200;
  const bg = root.querySelector<HTMLElement>('.cx-bg')!;
  const head = root.querySelector<HTMLElement>('.cx-head')!;
  const rest = restOf(root);
  veil?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: ms, easing: 'ease-in', fill: 'forwards' });
  const s0 = !act && !reduced() ? shown(src) : null;
  if (src && s0) {
    const m = between(root, src, s0, mode);
    m.bg.animate([m.big, m.small], { duration: ms, easing: CURVE, fill: 'forwards' });
    m.body.animate([m.whole, m.cut], { duration: ms, easing: CURVE, fill: 'forwards' });
    m.head.animate([{ transform: 'none', opacity: 1 }, { transform: m.away, opacity: 0 }], { duration: ms, easing: CURVE, fill: 'forwards' });
    for (const x of rest) x.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 90, easing: CURVE, fill: 'forwards' });
  } else {
    const k = reduced() ? [{ opacity: 1 }, { opacity: 0 }] : [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.98)' }];
    for (const x of [bg, head, ...rest]) x.animate(k, { duration: ms, easing: 'ease-in', fill: 'forwards' });
  }
  return ms;
}

/**
 * The box over the other apps appears from .97, with the material of the system behind it. On Windows the window is
 * the box, and the system's acrylic does not follow the page: the window shows at once, at the box's height. A hidden
 * window draws no frames, so it is told now, not on the next one.
 */
function floatIn(root: HTMLElement): void {
  if (platform.float?.split) return glassOn(root, 0);
  const ms = reduced() ? 120 : MS.mid;
  const k = reduced() ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: 'scale(.97)' }, { opacity: 1, transform: 'none' }];
  for (const x of [root.querySelector<HTMLElement>('.cx-bg')!, root.querySelector<HTMLElement>('.cx-head')!, ...restOf(root)]) x.animate(k, { duration: ms, easing: reduced() ? 'linear' : EASE.out });
  glassOn(root, ms);
}

/** It goes with a fade; closed by him (Esc, a click outside) it also shrinks to .98. On Windows, at once. */
function floatOut(root: HTMLElement, act: boolean): number {
  if (platform.float?.split) {
    glassOff(0);
    return 0;
  }
  const ms = reduced() ? 120 : MS.short;
  const k = act || reduced() ? [{ opacity: 1 }, { opacity: 0 }] : [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.98)' }];
  for (const x of [root.querySelector<HTMLElement>('.cx-bg')!, root.querySelector<HTMLElement>('.cx-head')!, ...restOf(root)]) x.animate(k, { duration: ms, easing: 'ease-in', fill: 'forwards' });
  glassOff(ms);
  return ms;
}

/** The context of a row: the place gets cut, its state stays. */
function Ctx({ text }: { text: string }) {
  const i = text.lastIndexOf(' · ');
  return (
    <span className="cx-c">
      <span className="cx-cp">{i < 0 ? text : text.slice(0, i)}</span>
      {i >= 0 && <span className="cx-cs">{` · ${text.slice(i + 3)}`}</span>}
    </span>
  );
}
const Marked = ({ text, words }: { text: string; words?: string[] | undefined }) => (
  <>
    {marks(text, words).map((x, i) => (x.bold ? <b key={i}>{x.text}</b> : x.text))}
  </>
);
const weekdayShort = (day: string) => WEEKDAYS[dayOf(day).getDay()]!.slice(0, 3);
function LifeDate({ day, open = true, big = false }: { day: string | null | undefined; open?: boolean; big?: boolean }) {
  const cls = `cx-vd${big ? ' cx-big' : ''}`;
  if (!day) return <span className={`${cls} none`}><Icon name="date" /></span>;
  return (
    <span className={`${cls}${open && late(day) ? ' late' : ''}`}>
      <small>{weekdayShort(day)}</small>
      <b>{dayOf(day).getDate()}</b>
    </span>
  );
}
const LifeTile = ({ size }: { size?: 'sm' | 'cx-big' }) => (
  <span className={`cx-vt${size ? ` ${size}` : ''}`}>
    <Icon name="date" />
  </span>
);
const TaskState = ({ t }: { t: Task }) => (
  <span className="cx-st">
    <Icon name={blocked(t) ? 'block' : stateIcon(t)} />
  </span>
);

function RowIcon({ d }: { d: Doc }) {
  const t = taskOf(d.id);
  switch (d.type) {
    case 'task':
      return t ? <TaskState t={t} /> : null;
    case 'jira': {
      const item = t && jiraItemOf(t);
      return item ? <TypeIcon item={item} /> : null;
    }
    case 'vida':
      return <LifeDate day={t?.due_date} open={!!t && opened(t)} />;
    case 'page':
      return <Icon name="doc" />;
    case 'proj': {
      const p = viewOf(d.id)?.project;
      return p ? (
        <span className="cx-lg">
          <Logo project={p} size={20} />
        </span>
      ) : null;
    }
    case 'vproj':
      return <LifeTile />;
    case 'make':
      return (
        <span className="cx-st plus">
          <Icon name="plus" />
        </span>
      );
    case 'remote':
      return d.remote ? <TypeIcon item={{ type: d.remote.type }} /> : null;
    default:
      return <Icon name={d.icon ?? 'filter'} />;
  }
}

/** The button that does what Enter does. */
const Go = ({ text }: { text: string }) => (
  <button type="button" className="btn ink" data-x="open">
    {text}
  </button>
);
const Rows = ({ rows }: { rows: Array<[string, React.ReactNode] | false | null | undefined> }) => (
  <dl>
    {rows.filter((x): x is [string, React.ReactNode] => !!x).map(([t, v]) => (
      <div key={t} style={{ display: 'contents' }}>
        <dt>{t}</dt>
        <dd>{v}</dd>
      </div>
    ))}
  </dl>
);
const stateOf = (d: Doc) => d.ctx.slice(d.ctx.lastIndexOf(' · ') + 3);

/** A page shows its first lines, read from its document. */
const plain = (md: string) =>
  md
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*(?:[#>]+|[-*+]\s+\[[ xX]\]|[-*+]|\d+\.)\s*/gm, '')
    .replace(/[*_`~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
function PagePeek({ d }: { d: Doc }) {
  const project = useQuery({ queryKey: ['project', d.project], queryFn: () => api().project(d.project!), enabled: !!d.project && !S.offline }, details);
  const documentId = project.data?.pages.find((x) => x.id === d.id)?.document_id;
  const doc = useQuery({ queryKey: ['document', documentId], queryFn: () => api().document(documentId!), enabled: !!documentId && !S.offline }, details);
  const body = doc.data ? plain(doc.data.body) : null;
  const excerpt = body === null ? '' : body.length > 200 ? `${body.slice(0, 200).replace(/\s\S*$/, '')}…` : body || s.center.empty;
  return (
    <>
      <div className="cx-pk-h">
        <span className="cx-st">
          <Icon name="doc" />
        </span>
        <span>{s.center.pageOf(nameOf(d.project!))}</span>
      </div>
      <h3>{d.title}</h3>
      <p className="cx-ex">{excerpt || ' '}</p>
      {doc.data && <small className="cx-by">{s.left.by(who(doc.data.updated_by), ago(doc.data.updated_at))}</small>}
      <div className="cx-pk-b">
        <Go text={s.center.open} />
      </div>
    </>
  );
}

function Peek({ d, q, makeIn }: { d: Doc | undefined; q: string; makeIn: string }) {
  if (!d) return <p className="cx-blank">{s.center.nothing}</p>;
  const t = taskOf(d.id);
  switch (d.type) {
    case 'task':
    case 'jira': {
      if (!t) return null;
      const p = viewOf(t.project_id)?.project;
      const item = d.type === 'jira' ? jiraItemOf(t) : undefined;
      const left = leftText(leftState(t), t);
      const by = [left.by, left.extra].filter(Boolean).join(' · ');
      return (
        <>
          <div className="cx-pk-h">
            {item ? <TypeIcon item={item} /> : <TaskState t={t} />}
            <span className="num">{t.key}</span>
          </div>
          <h3>{t.title || s.app.untitled}</h3>
          <Rows
            rows={[
              [s.center.state, <>{item ? item.status : stateOf(d)}{blocked(t) && <small>{whyOf(t)}</small>}</>],
              p && [s.center.where, <><Logo project={p} size={16} /><span>{p.name}</span></>],
              [s.center.date, t.due_date ? capital(dueText(t.due_date)) : s.center.noDate],
            ]}
          />
          <section className="cx-left">
            <h4>{s.center.left}</h4>
            <p>{left.text}</p>
            {by && <small>{by}</small>}
          </section>
          <div className="cx-pk-b">
            <Go text={s.center.open} />
            <button type="button" className="btn" data-x="resume">
              {s.center.resume}
            </button>
          </div>
        </>
      );
    }
    case 'vida': {
      if (!t) return null;
      return (
        <>
          <div className="cx-pk-h">
            <LifeDate day={t.due_date} open={opened(t)} big />
          </div>
          <h3>{t.title || s.app.untitled}</h3>
          <Rows rows={[[s.center.state, stateOf(d)], [s.center.where, `${s.life.name} · ${nameOf(t.project_id)}`], [s.center.date, t.due_date ? capital(whenText(t.due_date, today())) : s.center.noDate]]} />
          <div className="cx-pk-b">
            <Go text={s.center.openLife} />
          </div>
        </>
      );
    }
    case 'page':
      return <PagePeek key={d.id} d={d} />;
    case 'proj': {
      const v = viewOf(d.id);
      if (!v) return null;
      const n = missing(v.project.id);
      return (
        <>
          <div className="cx-pk-h">
            <Logo project={v.project} size={28} />
          </div>
          <h3>{v.project.name}</h3>
          <Rows rows={[[s.center.area, areaOf(v.project.id) || '—'], [s.center.launch, n ? s.home.missing(n) : s.home.ready]]} />
          <section className="cx-left">
            <h4>{s.center.left}</h4>
            <p>{leftText(v.left).text}</p>
          </section>
          <div className="cx-pk-b">
            <Go text={s.center.open} />
          </div>
        </>
      );
    }
    case 'vproj':
      return (
        <>
          <div className="cx-pk-h">
            <LifeTile size="cx-big" />
          </div>
          <h3>{d.title}</h3>
          <p className="cx-ex">{s.center.lifeOpen(lifeOpen(d.id!))}</p>
          <div className="cx-pk-b">
            <Go text={s.center.openLife} />
          </div>
        </>
      );
    case 'filter':
    case 'text': {
      const text = d.type === 'text';
      const n = text ? onBoard(() => true, d.q) : onBoard(FILTERS[d.filter!]);
      return (
        <>
          <div className="cx-pk-h">
            <span className="cx-st">
              <Icon name={d.icon ?? 'filter'} />
            </span>
            <span>{s.center.filterHead}</span>
          </div>
          <h3>{text ? `«${d.q}»` : d.title}</h3>
          <p className="cx-ex">{text ? s.center.textAbout(d.q!) : filterAbout(d.filter!)}</p>
          <Rows rows={[[s.center.onBoard, s.center.countShort(n)]]} />
          <p className="cx-tip">{text ? s.center.textTip : s.center.filterTip}</p>
          <div className="cx-pk-b">
            <Go text={s.center.filter} />
          </div>
        </>
      );
    }
    case 'make':
      return (
        <>
          <div className="cx-pk-h">
            <span className="cx-st plus">
              <Icon name="plus" />
            </span>
            <span>{s.center.newTask}</span>
          </div>
          <h3>{capital(q.trim())}</h3>
          <p className="cx-ex">{s.center.makeAbout(makeIn)}</p>
          <div className="cx-pk-b">
            <Go text={s.center.makeTask} />
          </div>
        </>
      );
    case 'remote': {
      const x = d.remote!;
      const home = S.projects.find((p) => p.project.origin === 'jira' && x.key.startsWith(`${p.project.key}-`))?.project;
      return (
        <>
          <div className="cx-pk-h">
            <TypeIcon item={{ type: x.type }} />
            <span className="num">{x.key}</span>
          </div>
          <h3>{x.title}</h3>
          <Rows rows={[[s.center.state, x.status], home && [s.center.where, <><Logo project={home} size={16} /><span>{home.name}</span></>]]} />
          <p className="cx-tip">{s.center.jiraTip}</p>
          <div className="cx-pk-b">
            <Go text={s.center.openJira} />
          </div>
        </>
      );
    }
    default:
      return (
        <>
          <div className="cx-pk-h">
            <span className="cx-st">
              <Icon name={d.icon ?? 'filter'} />
            </span>
            <span>{s.center.action}</span>
          </div>
          <h3>{d.title}</h3>
          <div className="cx-pk-b">
            <Go text={s.center.open} />
          </div>
        </>
      );
  }
}

const ACT: Record<Doc['type'], string> = { task: s.center.open, jira: s.center.open, vida: s.center.openLife, page: s.center.open, proj: s.center.open, vproj: s.center.open, act: s.center.open, filter: s.center.filter, text: s.center.filter, make: s.center.makeTask, remote: s.center.openJira };
const Key = ({ k, text }: { k: string; text: string }) => (
  <span>
    <kbd>{k}</kbd> {text}
  </span>
);

/** The chips of a new task, in the order that matters there: Vida starts with the date. */
type ChipId = 'p' | 'due' | 'st' | 'label';
const CHIPS: Record<ChipId, string> = { p: s.center.chipProject, due: s.center.chipDate, st: s.center.chipState, label: s.center.chipLabel };
function Chip({ id, d }: { id: ChipId; d: Draft }) {
  const life = !!d.project && isLife(d.project);
  const status = columns().find((c) => c.id === d.status);
  const label = d.label ? S.labels.find((l) => l.name === d.label) : undefined;
  const value = id === 'p' ? draftName(d.project) : id === 'due' ? (d.due ? chipDate(d.due) : '') : id === 'st' ? (status?.name ?? '') : (d.label ?? '');
  const project = d.project ? viewOf(d.project)?.project : undefined;
  const lead =
    id === 'p' ? (life ? <LifeTile size="sm" /> : project ? <Logo project={project} size={16} /> : <Icon name="folder" />) : id === 'st' ? <Icon name={status ? stateIcon(status) : 'todo'} /> : id === 'label' && label ? <LabelIcon label={label} /> : <Icon name={id === 'due' ? 'date' : 'tag'} />;
  const title = id === 'due' && d.due ? `${capital(WEEKDAYS[dayOf(d.due).getDay()]!)} ${dayOf(d.due).toLocaleDateString('es', { day: 'numeric', month: 'long', year: 'numeric' })}` : undefined;
  return (
    <button type="button" className={`cx-chip${id === 'due' && d.got ? ' got' : ''}${value ? '' : ' empty'}`} data-c={id} aria-haspopup="menu" aria-label={s.center.chip(CHIPS[id], value)} title={title}>
      {lead}
      <span>{value || CHIPS[id]}</span>
    </button>
  );
}

export function Center() {
  useBoard();
  const c = S.center!;
  const mode = c.mode;
  const float = c.float;
  const el = useRef<HTMLElement>(null);
  const veil = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState(c.q);
  const [draft, setDraft] = useState<Draft | null>(() => (c.mode === 'make' ? newDraft({ project: c.project, title: c.title, float }) : null));
  /** Until he moves it, the selection follows the list. */
  const [pickKey, setPickKey] = useState<string | null>(null);
  const [sem, setSem] = useState<Sem>('none');
  const [meant, setMeant] = useState<{ q: string; list: Doc[] } | null>(null);
  const [lateQ, setLateQ] = useState('');
  const [remote, setRemote] = useState<Remote | null>(null);
  const [twin, setTwin] = useState<Task | null>(null);
  const [wide, setWide] = useState(() => !float && isWide());
  const [inNote, setInNote] = useState(false);
  const [said, setSaid] = useState('');
  /** The box over the other apps is saving: a second Enter waits. */
  const sending = useRef(false);
  const scroll = useRef(false);
  const closing = useRef(false);
  const h0 = useRef(0);
  const srcEl = useRef<HTMLElement | null>(null);

  const qt = q.trim();
  const jira = !!S.jira && linked() && !S.offline;
  const makeIn = draftName(startIn(float));
  const r = useMemo(
    () => (mode === 'find' ? results({ q, sem, meant: qt.length < 3 ? [] : meant?.q === qt ? meant.list : null, late: lateQ === qt, remote, jira, makeIn }) : null),
    // What it reads from the board changes with these.
    [mode, q, qt, sem, meant, lateQ, remote, jira, makeIn, S.tasks, S.projects, S.jira, S.life.hide, S.offline, S.pick, S.statuses, S.spaces],
  );
  const opts = r?.opts ?? [];
  const at = pickKey === null ? -1 : opts.findIndex((d) => d.k === pickKey);
  const n = !opts.length ? -1 : at >= 0 ? at : Math.min(r!.pick, opts.length - 1);
  const sel = n >= 0 ? opts[n] : undefined;

  // What the latest draw knows, for the moves that come from outside.
  const now = useRef({ mode, q, draft });
  now.current = { mode, q, draft };

  // «Por significado»: asked once, when the panel opens.
  useEffect(() => {
    if (S.offline || !linked()) return;
    let live = true;
    api()
      .meaning()
      .then(
        (m) => live && setSem(m.state === 'ready' ? 'on' : m.state === 'indexing' ? 'prep' : m.state === 'failed' ? 'down' : 'missing'),
        () => live && setSem('none'),
      );
    return () => void (live = false);
  }, []);
  // By meaning answers by itself, later; the exact results never wait for it.
  useEffect(() => {
    if (mode !== 'find' || qt.length < 3 || (sem !== 'on' && sem !== 'prep')) return;
    let live = true;
    const ask = setTimeout(() => {
      api()
        .search(qt)
        .then(
          (hits) => live && setMeant({ q: qt, list: hits.filter((x) => x.meaning).flatMap((x) => meantDoc(x) ?? []) }),
          () => live && setSem('down'),
        );
    }, 250);
    const wait = setTimeout(() => live && setLateQ(qt), 300);
    return () => {
      live = false;
      clearTimeout(ask);
      clearTimeout(wait);
    };
  }, [mode, qt, sem]);
  // Jira, only to read, once he stops typing.
  useEffect(() => {
    if (mode !== 'find' || !jira || !qt) return;
    if (qt.length < 2) return void setRemote({ q: qt, list: [], down: false });
    let live = true;
    const ask = setTimeout(() => {
      api()
        .findJira(qt)
        .then(
          (list) => live && setRemote({ q: qt, list: list.map(remoteDoc), down: false }),
          () => live && setRemote({ q: qt, list: [], down: true }),
        );
    }, 1100);
    return () => {
      live = false;
      clearTimeout(ask);
    };
  }, [mode, qt, jira]);
  // «Ya hay una parecida»: 400 ms after he stops typing the title.
  const title = mode === 'make' ? (draft?.title.trim() ?? '') : '';
  useEffect(() => {
    if (title.length < 3 || !linked() || S.offline) return void setTwin(null);
    let live = true;
    const ask = setTimeout(() => {
      api()
        .similarTo(title)
        .then((list) => {
          if (!live) return;
          const all = [...S.tasks.values()];
          const found = list.flatMap((x) => all.find((t) => t.key === x.key || t.former_keys?.includes(x.key)) ?? []).find((t) => opened(t) && !unseenHere(t.project_id));
          setTwin(found ?? null);
        }, () => live && setTwin(null));
    }, 400);
    return () => {
      live = false;
      clearTimeout(ask);
    };
  }, [title]);
  useEffect(() => noteMiss(qt, !!qt && !!r?.none), [qt, r?.none]);
  // Vida hidden while its task is being written: the task goes where a new one goes.
  useEffect(() => {
    if (S.life.hide && draft?.project && isLife(draft.project)) setDraft((d) => d && { ...d, project: startIn(float) });
  }, [S.life.hide]);
  useEffect(() => {
    if (float) return;
    const size = () => setWide(isWide());
    addEventListener('resize', size);
    return () => removeEventListener('resize', size);
  }, [float]);

  const focusInput = () => {
    const i = input.current;
    if (!i) return;
    i.focus({ preventScroll: true });
    i.setSelectionRange(i.value.length, i.value.length);
  };

  const close = (o: CloseOptions = {}) => {
    const root = el.current;
    if (closing.current || !root) return;
    closing.current = true;
    const cur = now.current;
    if (!o.act && cur.mode === 'make') keepDraft(cur.draft);
    root.inert = true;
    mount(null);
    const src = srcEl.current;
    const back = backTo();
    const toBack = !o.act || o.back;
    // The field is hidden until the panel is back in it: the focus waits for it.
    const late = toBack && !!back && back === barOf(S.center?.src);
    if (toBack && back?.isConnected && !late) back.focus({ preventScroll: true });
    let ended = false;
    let timer = 0;
    const done = () => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      src?.classList.remove('cx-src');
      ends(null);
      flushSync(() => update(() => S.center?.n === c.n && (S.center = null)));
      if (late && back.isConnected && !S.center) back.focus({ preventScroll: true });
    };
    ends(done);
    if (o.quick) {
      if (float) glassOff(0);
      return done();
    }
    timer = window.setTimeout(done, float ? floatOut(root, !!o.act) : morphOut(root, veil.current, src, cur.mode, !!o.act));
  };
  /** Buscar ⇄ Crear in the same panel: the height follows, the content crossfades. What he typed goes along. */
  const swap = (to: Mode, o: { title?: string } = {}) => {
    const cur = now.current;
    const root = el.current;
    if (closing.current || !root || float || (cur.mode === to && o.title == null)) return;
    const why = to === 'make' ? whyRead() : '';
    if (why) return setSaid(why);
    h0.current = root.offsetHeight;
    if (cur.mode === 'make') keepDraft(cur.draft);
    if (to === 'make') setDraft(newDraft({ title: o.title ?? cur.q.trim() }));
    else {
      // What he was about to create becomes the search: he sees if it already exists.
      const t = cur.draft?.title.trim();
      if (t) setQ(t);
      setPickKey(null);
    }
    setSaid('');
    update(() => S.center && (S.center = { ...S.center, mode: to, src: S.center.src ? (to === 'find' ? 'field' : 'add') : null }));
  };
  const liveRef = useRef({ close, swap });
  liveRef.current = { close, swap };

  useLayoutEffect(() => {
    mount({ close: (o) => liveRef.current.close(o), swap: (m, o) => liveRef.current.swap(m, o) });
    focusInput();
    const src = sourceOf(c.src);
    if (float) floatIn(el.current!);
    else morphIn(el.current!, veil.current, src, mode);
    return () => {
      if (!closing.current) mount(null);
      srcEl.current?.classList.remove('cx-src');
    };
  }, []);
  // The bar item it came from stays hidden while it is out.
  useLayoutEffect(() => {
    const x = sourceOf(c.src);
    if (srcEl.current !== x) srcEl.current?.classList.remove('cx-src');
    srcEl.current = x;
    if (!closing.current) x?.classList.add('cx-src');
  }, [c.src]);
  const first = useRef(true);
  useLayoutEffect(() => {
    if (first.current) return void (first.current = false);
    const root = el.current!;
    focusInput();
    const main = root.querySelector<HTMLElement>('.cx-main')!;
    if (reduced()) return void main.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 120, easing: 'linear' });
    const h1 = root.offsetHeight;
    if (h0.current && h0.current !== h1) root.querySelector('.cx-bg')!.animate([{ height: `${h0.current}px` }, { height: `${h1}px` }], { duration: 200, easing: CURVE });
    main.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: 'ease-out' });
  }, [mode]);
  useLayoutEffect(() => {
    if (!scroll.current || n < 0) return;
    scroll.current = false;
    el.current?.querySelector(`#cx-o-${n}`)?.scrollIntoView({ block: 'nearest' });
  });
  // A click outside closes it, as a menu of the system.
  useEffect(() => {
    const out = (e: PointerEvent) => !(e.target as Element).closest?.('.cx, .menu, .cx-fpill') && liveRef.current.close();
    addEventListener('pointerdown', out, true);
    return () => removeEventListener('pointerdown', out, true);
  }, []);

  /** What a row does. */
  const go = (d: Doc | undefined, row?: Element | null) => {
    if (!d || closing.current) return;
    const what = run(d);
    if (what === 'make') return swap('make', { title: qt });
    if (what === 'filter') {
      const from = shown(row ?? el.current?.querySelector(`#cx-o-${opts.indexOf(d)}`) ?? null);
      close({ act: true, back: true });
      flushSync(() => setFilter(filterOf(d)!));
      const pill = document.querySelector<HTMLElement>('.cx-fpill');
      if (from && pill && !reduced()) {
        const to = pill.getBoundingClientRect();
        pill.animate([{ transform: `translate(${from.left + 8 - to.left}px,${from.top + (from.height - to.height) / 2 - to.top}px)`, opacity: 0.2 }, { transform: 'none', opacity: 1 }], { duration: 260, easing: CURVE });
      }
      return;
    }
    close({ act: true });
    openDoc(d);
  };
  const save = async () => {
    const d = now.current.draft;
    if (!d || closing.current) return;
    if (!d.title.trim()) return focusInput();
    // Nowhere to put it yet: he picks the project, as with the old box.
    const chip = el.current?.querySelector<HTMLElement>('.cx-chip[data-c="p"]');
    if (!d.project) return void (chip && chipMenu(chip));
    const why = whyMake(float);
    if (why) return setSaid(why);
    // The box over the other apps goes once the save answered (the board, or this computer keeping it).
    // If it could not, it stays with what he wrote, and Enter tries again.
    if (float) {
      if (sending.current) return;
      sending.current = true;
      keepDraft(d);
      const saved = await saveDraft(d, true);
      sending.current = false;
      if (!saved) return setSaid(s.center.notSaved);
      keepDraft(null);
      if (!closing.current) close({ act: true });
      return;
    }
    keepDraft(null);
    close({ act: true });
    if (!(await saveDraft(d, float))) keepDraft(d);
  };
  const openTwin = () => {
    const t = twin;
    if (!t) return;
    keepDraft(now.current.draft);
    close({ act: true });
    if (isLife(t.project_id)) openLife(t.id);
    else openCard(t.id, { quick: true });
  };
  const set = (o: Partial<Draft>) => setDraft((d) => d && { ...d, ...o });
  const chipMenu = (b: HTMLElement) => {
    const d = now.current.draft;
    if (!d) return;
    const id = b.dataset.c as ChipId;
    let items: MenuItems;
    if (id === 'p') {
      const pick = (pid: string) => ({ name: nameOf(pid), on: d.project === pid, run: () => set({ project: pid }) });
      const inbox = inboxOf()?.project.id;
      items = inbox ? [pick(inbox)] : [];
      for (const sp of S.spaces) {
        const ps = S.projects.filter((p) => p.project.space_id === sp.id && takes(p.project.id) && !isLife(p.project.id));
        if (ps.length) items.push(null, { name: sp.name, disabled: true }, ...ps.map((p) => pick(p.project.id)));
      }
      const life = S.life.hide ? [] : lifeProjects();
      if (life.length) items.push(null, { name: s.life.name, disabled: true }, ...life.map((p) => pick(p.project.id)));
      // No inbox: no line above the first folder.
      if (items[0] === null) items.shift();
    } else if (id === 'due') {
      items = [...dueChoices().map((x) => ({ name: x.name, on: d.due === x.day, run: () => set({ due: x.day, manual: true, got: false }) })), null, { name: s.center.noDate, on: !d.due, run: () => set({ due: null, manual: true, got: false }) }];
    } else if (id === 'st') items = columns().map((x) => ({ name: x.name, on: d.status === x.id, run: () => set({ status: x.id }) }));
    else items = [...S.labels.map((l) => ({ name: l.name, on: d.label === l.name, run: () => set({ label: l.name }) })), null, { name: s.center.noLabel, on: !d.label, run: () => set({ label: null }) }];
    showMenu(b.getBoundingClientRect(), items);
  };

  const onKey = (e: KeyEvent) => {
    const k = e.key;
    const cmd = e.metaKey || e.ctrlKey;
    const t = e.target as HTMLElement;
    const inp = t === input.current;
    // Esc and the Vida shortcut go on to the window.
    if (k === 'Escape' || (e.code === 'Period' && e.shiftKey && cmd)) return;
    e.stopPropagation();
    if (e.nativeEvent.isComposing) return;
    if (k === 'Tab') {
      const l = [...el.current!.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((x) => x.offsetParent && !x.closest('[hidden]'));
      e.preventDefault();
      l[(l.indexOf(t) + (e.shiftKey ? -1 : 1) + l.length) % l.length]?.focus({ preventScroll: true });
      return;
    }
    if (mode === 'find') {
      if (inp && (k === 'ArrowDown' || k === 'ArrowUp')) {
        e.preventDefault();
        if (!opts.length) return;
        const to = Math.max(0, Math.min(opts.length - 1, n + (k === 'ArrowDown' ? 1 : -1)));
        scroll.current = true;
        return setPickKey(opts[to]!.k);
      }
      // ⌘↩ creates with what he typed, from any row.
      if (inp && k === 'Enter' && cmd) {
        e.preventDefault();
        if (qt) swap('make', { title: qt });
        return;
      }
      if (inp && k === 'Enter') {
        e.preventDefault();
        return go(sel);
      }
      if (inp && cmd && k.toLowerCase() === 'c' && input.current!.selectionStart === input.current!.selectionEnd && sel && (sel.type === 'task' || sel.type === 'jira')) {
        e.preventDefault();
        noteRecent(sel.k);
        void resume(sel.id!);
        close({ act: true, back: true });
      }
      return;
    }
    if ((inp && k === 'Enter' && !e.shiftKey) || (t.matches('.cx-note') && k === 'Enter' && cmd)) {
      e.preventDefault();
      void save();
    }
  };
  const onClick = (e: ClickEvent) => {
    const t = e.target as Element;
    const m = t.closest<HTMLElement>('[data-m]');
    if (m) return swap(m.dataset.m as Mode);
    const x = t.closest<HTMLElement>('[data-x]');
    if (x) return x.dataset.x === 'resume' && sel?.id ? void resume(sel.id) : go(sel);
    if (t.closest('.cx-tw-go')) return openTwin();
    const chip = t.closest<HTMLElement>('.cx-chip');
    if (chip) return chipMenu(chip);
    const row = t.closest<HTMLElement>('.cx-row');
    if (row) {
      const d = opts[Number(row.dataset.n)];
      if (d) setPickKey(d.k);
      return go(d, row);
    }
    if (!t.closest('button, textarea, input')) input.current?.focus({ preventScroll: true });
  };
  const lastXY = useRef('');
  const onMove = (e: MoveEvent) => {
    const xy = `${e.screenX},${e.screenY}`;
    if (xy === lastXY.current) return;
    lastXY.current = xy;
    const row = (e.target as Element).closest?.<HTMLElement>('.cx-row');
    const d = row && opts[Number(row.dataset.n)];
    if (d && d.k !== sel?.k) setPickKey(d.k);
  };
  const typed = (v: string) => {
    setSaid('');
    if (mode === 'find') {
      setQ(v);
      setPickKey(null);
    } else setDraft((d) => d && read({ ...d, title: v }));
  };

  const life = mode === 'make' && !!draft?.project && isLife(draft.project);
  const chips: ChipId[] = life ? ['due', 'p', 'st'] : ['p', 'due', 'st', 'label'];
  const why = mode === 'make' ? whyMake(float) : '';
  const say =
    said ||
    (mode === 'make'
      ? why || (float && S.offline ? s.center.offline : s.center.dueWords)
      : r!.say);
  /** In amber with a dot: the box without the board, or a save that did not go. */
  const warn = float && mode === 'make' && (said === s.center.notSaved || (!said && !why && S.offline));
  const peek = wide && mode === 'find';
  const keys =
    mode === 'make'
      ? [<Key key="s" k={inNote ? `${mod()}${enterKey()}` : enterKey()} text={s.center.save} />]
      : sel
        ? [
            <Key key="a" k={enterKey()} text={ACT[sel.type]} />,
            wide && (sel.type === 'task' || sel.type === 'jira') && <Key key="c" k={`${mod()}C`} text={s.center.resume} />,
            r!.none && sel.type !== 'make' && <Key key="m" k={`${mod()}${enterKey()}`} text={s.center.makeTask} />,
          ]
        : [];

  return (
    <>
      {!float && <div className="cx-veil" ref={veil} aria-hidden="true" />}
      <section ref={el} className="cx" role="dialog" aria-modal="true" aria-label={mode === 'find' ? s.center.find : s.center.newTask} data-mode={mode} onKeyDown={onKey} onClick={onClick} onPointerMove={onMove}>
        <div className="cx-bg" />
        <div className="cx-body">
          <header className="cx-head">
            <span className="cx-lead" aria-hidden="true">
              {mode === 'find' ? (
                <Icon name="search" />
              ) : (
                <span className="cx-plus">
                  <Icon name="plus" />
                </span>
              )}
            </span>
            <input
              ref={input}
              className="cx-in"
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={mode === 'find' ? q : (draft?.title ?? '')}
              onChange={(e) => typed(e.target.value)}
              placeholder={mode === 'find' ? s.center.find : life ? s.center.lifeHint : s.center.makeHint}
              enterKeyHint={mode === 'find' ? 'search' : 'done'}
              aria-label={mode === 'find' ? s.center.findLabel : s.center.makeLabel}
              {...(mode === 'find' ? { role: 'combobox', 'aria-expanded': true, 'aria-controls': 'cx-list', 'aria-autocomplete': 'list' as const, ...(n >= 0 ? { 'aria-activedescendant': `cx-o-${n}` } : {}) } : {})}
            />
            {!float && (
              <div className="cx-seg" role="tablist" aria-label={s.center.mode}>
                <button type="button" role="tab" data-m="find" tabIndex={-1} title={s.center.findTitle(mod())} aria-selected={mode === 'find'}>
                  {s.center.find}
                </button>
                <button type="button" role="tab" data-m="make" tabIndex={-1} title={s.center.makeTitle(mod())} aria-selected={mode === 'make'}>
                  {s.center.make}
                </button>
              </div>
            )}
          </header>
          <div className="cx-main">
            <div className="cx-list" id="cx-list" role="listbox" aria-label={s.center.results}>
              {r?.items.map((it: Line, i) =>
                'h' in it ? (
                  <div key={`h${i}`} className="cx-g" role="presentation">
                    {it.h}
                  </div>
                ) : 'line' in it ? (
                  <div key={`l${i}`} className={`cx-line cx-${it.line}`} role="presentation">
                    {it.line === 'wait' && <span className="cx-spin" aria-hidden="true" />}
                    {it.line === 'fix' && <Icon name="approx" />}
                    {it.line === 'down' && <Icon name="alert" />}
                    <span>
                      {it.text}
                      {it.bold && <b>{it.bold}</b>}
                    </span>
                  </div>
                ) : (
                  <div key={it.d.k} className="cx-row" role="option" id={`cx-o-${it.n}`} data-n={it.n} aria-selected={it.n === n}>
                    <span className="cx-ic">
                      <RowIcon d={it.d} />
                    </span>
                    <span className="cx-t">
                      {it.d.type === 'make' ? (
                        <>
                          {s.center.makeRow('').slice(0, -2)}«<b>{qt}</b>»
                        </>
                      ) : (
                        <Marked text={it.d.title} words={it.words} />
                      )}
                    </span>
                    <Ctx text={it.d.ctx} />
                  </div>
                ),
              )}
            </div>
            <aside className="cx-peek" aria-label={s.center.peek} hidden={!peek}>
              {peek && <Peek d={sel} q={q} makeIn={makeIn} />}
            </aside>
            <div className="cx-make">
              {draft && (
                <>
                  <div className="cx-twin" aria-live="polite">
                    {twin && (
                      <>
                        <Icon name="approx" />
                        <span className="cx-tw-t">
                          {s.center.twin}«<b>{twin.title}</b>»
                        </span>
                        <span className="cx-tw-dot" aria-hidden="true">
                          ·
                        </span>
                        <button type="button" className="cx-tw-go">
                          {s.center.open}
                        </button>
                      </>
                    )}
                  </div>
                  <div className="cx-chips" role="group" aria-label={s.center.chips}>
                    {chips.map((id) => (
                      <Chip key={id} id={id} d={draft} />
                    ))}
                  </div>
                  <textarea
                    className="cx-note"
                    rows={2}
                    placeholder={s.center.note}
                    aria-label={s.center.noteLabel}
                    hidden={life}
                    value={draft.note}
                    onChange={(e) => set({ note: e.target.value })}
                    onFocus={() => setInNote(true)}
                    onBlur={() => setInNote(false)}
                  />
                  <p className="cx-warn" hidden={!(life && !S.life.warned)}>
                    <Icon name="agent" />
                    <span>{s.life.warn}</span>
                  </p>
                </>
              )}
            </div>
          </div>
          <footer className="cx-foot">
            <span className={`cx-say${warn ? ' warn' : ''}`} aria-live="polite">
              {say}
            </span>
            <span className="cx-k">
              {keys}
              <Key k={escKey()} text={s.center.close} />
            </span>
          </footer>
        </div>
      </section>
    </>
  );
}

/** Keeps a draft for the next time, even if it was not drawn. */
export const canKeep = canHold;
