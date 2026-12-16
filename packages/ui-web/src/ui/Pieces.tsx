import type { Label, Project, Task } from '@task-board/core';
import { EASE, MS } from '@task-board/tokens';
import { memo, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { blocked, doneOf, external, kidsOf, newsOf, nameOf, taskOf, viewOf, waitOf, whyOpen } from '../derive.ts';
import { useFile } from '../files.ts';
import { Icon, isIcon } from '../icons.tsx';
import { reduced } from '../motion.ts';
import { S } from '../store.ts';
import { s } from '../strings/index.ts';
import { days, dueText, initials, keepKeys, level, short, since } from '../words.ts';

export const Dot = () => (
  <>
    <i className="dot" />
    <span className="sr">{s.app.isNew}</span>
  </>
);

/** Without a logo: its initials on a soft colour of its own. No colour repeats until the six are used. */
const TINT = ['blue', 'ochre', 'violet', 'green', 'pink', 'red'];
const tintOf = (id: string) => {
  // By age, so a project keeps its colour when it changes place. One that does not exist yet comes after all of them.
  const older = S.projects.filter(({ project: p }) => !p.is_inbox && !p.icon.attachment_id && !p.icon.emoji && (!id || p.id < id)).length;
  return TINT[older % TINT.length]!;
};

export const Picture = ({ id, fallback }: { id: string; fallback: string }) => {
  const link = useFile(id);
  // A link that no longer opens shows the initials, not an empty square.
  const [broken, setBroken] = useState('');
  if (link === 'missing' || (link && link.url === broken)) return fallback;
  return link && <img src={link.url} alt="" draggable={false} onError={() => setBroken(link.url)} />;
};

export function Logo({ project, size }: { project: Pick<Project, 'id' | 'name' | 'icon'> & { is_inbox?: boolean }; size: number }) {
  const { icon, name } = project;
  const text = initials(name);
  const style = { '--z': `${size}px` } as React.CSSProperties;
  if (icon.attachment_id)
    return (
      <span className="logo" style={style}>
        <Picture id={icon.attachment_id} fallback={text} />
      </span>
    );
  if (project.is_inbox && !icon.emoji)
    return (
      <span className="logo none unsorted" style={style}>
        <Icon name="tray" />
      </span>
    );
  return (
    <span className={`logo ${icon.emoji ? 'emoji' : `none c-${tintOf(project.id)}`}`} style={style} aria-hidden="true">
      {icon.emoji ?? (size < 20 ? text[0] : text)}
    </span>
  );
}

export const LabelIcon = ({ label }: { label: Pick<Label, 'icon' | 'color'> }) => <Icon name={label.icon && isIcon(label.icon) ? label.icon : 'dot'} className={`c-${label.color ?? 'ink'}`} />;
export const LabelTag = ({ label }: { label: Label }) => (
  <span className="lb">
    <LabelIcon label={label} />
    {label.name}
  </span>
);

/** The new text rises into place. The first one is just there. */
export function Swap({ text, children }: { text: string; children?: ReactNode }) {
  const el = useRef<HTMLSpanElement>(null);
  const last = useRef(text);
  useLayoutEffect(() => {
    if (last.current === text) return;
    last.current = text;
    if (!reduced()) el.current!.animate([{ opacity: 0, transform: 'translateY(.5em)' }, { opacity: 1, transform: 'none' }], { duration: MS.mid, easing: EASE.out });
  }, [text]);
  return <span ref={el}>{children ?? text}</span>;
}

const LaunchMark = () => (
  <span title={s.board.launch}>
    <Icon name="launch" />
    <span className="sr">{s.board.launch}</span>
  </span>
);

interface CardData {
  task: Task;
  kids: Task[];
  project: Project | undefined;
  parent: string;
  why: string;
  isNew: boolean;
  open: boolean;
  unfold: boolean;
  sel: boolean;
  /** The day it was drawn, so the dates change at midnight. */
  today: string;
}
export const cardData = (task: Task): CardData => ({
  task,
  kids: kidsOf(task.id),
  project: viewOf(task.project_id)?.project,
  parent: taskOf(task.parent?.id)?.title ?? task.parent?.title ?? '',
  why: blocked(task) ? keepKeys(waitOf(task)) : '',
  isNew: S.marks.has(task.id),
  open: S.open === task.id,
  unfold: S.unfold.has(task.id),
  sel: S.sel.includes(task.id),
  today: new Date().toDateString(),
});
const sameCard = (a: CardData, b: CardData) =>
  (Object.keys(a) as (keyof CardData)[]).every((k) => {
    if (k === 'kids') return a.kids.length === b.kids.length && a.kids.every((t, i) => t === b.kids[i]);
    if (k === 'project') return a.project?.name === b.project?.name && a.project?.icon.attachment_id === b.project?.icon.attachment_id && a.project?.icon.emoji === b.project?.icon.emoji;
    return a[k] === b[k];
  });

/** Days without a change after which an open card says it is still. */
const STILL = 20;

export const Card = memo(function Card({ task: t, project, parent, why, isNew, open, unfold, sel, kids }: CardData) {
  const end = !!t.closed_at || t.category === 'done' || t.category === 'canceled';
  const quiet = level(days(newsOf(t)));
  const away = external(t);
  // Still for weeks: said in words at the foot. Waiting wins, since it already says since when.
  const still = !away && !end && !why && days(newsOf(t)) > STILL ? days(newsOf(t)) : 0;
  const name = ['card', away && 'jira', `s${t.category === 'done' ? Math.max(1, quiet) : quiet}`, t.parent && 'small', why && 'wait', still && 'quiet', t.category === 'done' && 'done', isNew && 'new', open && 'is-open', sel && 'sel'].filter(Boolean).join(' ');
  const title = <div className="c-title">{t.title || s.app.untitled}</div>;
  // Waiting is a band at the foot of the card, with an hourglass. The card stays white.
  const wait = why && (
    <div className="c-wait">
      <Icon name="block" />
      <span>
        {whyOpen(why)}, {since(t.block!.since)}
      </span>
    </div>
  );
  const freed = !why && t.unblocked?.by_key && !end ? <div className="c-note">{s.block.freed(t.unblocked.by_key)}</div> : null;
  const stillNote = still > 0 && (
    <span className="still">
      <Icon name="clock2" />
      {s.board.still(still)}
    </span>
  );
  const launch = t.for_launch && !end && <LaunchMark />;
  const attrs = { className: name, 'data-id': t.id, role: 'button', tabIndex: -1 };
  if (t.parent)
    return (
      <li {...attrs}>
        <div className="c-top">
          <Icon name="sub" />
          <span>{away ? s.jira.partOf(t.external_parent_key!) : parent}</span>
          {isNew && <Dot />}
          {launch}
        </div>
        {title}
        {freed}
        {stillNote && <div className="c-foot">{stillNote}</div>}
        {wait}
      </li>
    );
  const [done, total] = doneOf(t.id);
  const subs = (away ? s.jira.mine : s.task.doneOf)(done, total);
  const due = t.due_date && !end ? t.due_date : null;
  return (
    <li {...attrs}>
      <div className="c-top">
        {project && !away && <Logo project={project} size={18} />}
        <span>{!away ? (project?.name ?? nameOf(t.project_id)) : t.external_parent_key ? s.jira.partOf(t.external_parent_key) : t.key}</span>
        {isNew && <Dot />}
        <span className="num">{!still && short(newsOf(t))}</span>
      </div>
      {title}
      {freed ?? (!why && t.category === 'doing' && t.note && <div className="c-note">{t.note.text}</div>)}
      {!!(stillNote || total || due || t.labels.length || t.attachments || t.comments || launch) && (
        <div className="c-foot">
          {stillNote}
          {total > 0 && (
            <button type="button" className="c-subs" tabIndex={-1} data-fold={t.id} aria-expanded={unfold} aria-label={s.board.subtasksDone(subs)}>
              <Icon name="sub" />
              <span className="num">{subs}</span>
              <Icon name="down" className="ch" />
            </button>
          )}
          {due && (
            <span className={days(due) > 0 ? 'late' : ''}>
              <Icon name="date" />
              {dueText(due)}
            </span>
          )}
          {t.labels.map((l) => (
            <LabelTag key={l.id} label={l} />
          ))}
          {t.attachments > 0 && (
            <span className="num" title={s.board.files}>
              <Icon name="clip" />
              {t.attachments}
            </span>
          )}
          {t.comments > 0 && (
            <span className="num" title={s.board.comments}>
              <Icon name="note" />
              {t.comments}
            </span>
          )}
          {launch}
        </div>
      )}
      {unfold && total > 0 && (
        <div className="c-list">
          {kids.map((x) => (
            <button key={x.id} type="button" tabIndex={-1} data-open={x.id} className={x.category}>
              <Icon name={stateIcon(x)} />
              <span>{x.title}</span>
            </button>
          ))}
        </div>
      )}
      {wait}
    </li>
  );
}, sameCard);

export const stateIcon = (t: Pick<Task, 'category'>) => (t.category === 'backlog' ? 'todo' : t.category);

/** The logos of the board, in the computer where it lives. */
/** `from` and `to`: part of them, as while the board moves and they are halfway across. */
export const Logos = ({ from = 0, to = 15 }: { from?: number; to?: number }) => (
  <div>
    {S.projects
      .filter((p) => p.project.status !== 'paused')
      .slice(from, to)
      .map(({ project }) => (
        <Logo key={project.id} project={project} size={20} />
      ))}
  </div>
);
