import { LIMITS, type LeftState, type Task } from '@task-board/core';
import { SPRING } from '@task-board/tokens';
import { useQuery } from '@tanstack/react-query';
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { addSubtasks, openInJira, orderSub, pick, pickState, resume, saveTitle, setDue, setLaunch, setNote, toTask, typeTitle, unblock } from '../actions.ts';
import { blocked, doneOf, external, inInbox, jiraItemOf, kidsOf, leftState, leftText, opened, taskOf, viewOf, waitOf, who } from '../derive.ts';
import { closeCard, openCard } from '../detail.ts';
import { useDocument } from '../documents.ts';
import { MarkdownEditor, type EditorHandle } from '../editor/MarkdownEditor.tsx';
import { Icon } from '../icons.tsx';
import { closePopup, popups, showMenu } from '../menu.ts';
import { flip } from '../motion.ts';
import { reading, S } from '../store.ts';
import { s } from '../strings/index.ts';
import { api, denied, details, failed } from '../sync.ts';
import { days, dueText, onDay, since } from '../words.ts';
import { giveProject } from './ListMenus.tsx';
import { labelPanel, stateItems, taskItems } from './Panels.tsx';
import { openTaskPast, TaskPast } from './Past.tsx';
import { LabelTag, Logo, stateIcon } from './Pieces.tsx';
import { Attach, Composer, Talk, useTalk, type Place } from './Talk.tsx';
import { JiraTask } from './JiraTask.tsx';
import { Guard, WritingLine } from './Writing.tsx';

const FIELD_SIZING = CSS.supports('field-sizing', 'content');
const fit = (el: HTMLTextAreaElement) => {
  if (FIELD_SIZING) return;
  el.style.height = 'auto';
  el.style.height = `${el.scrollHeight}px`;
};

interface FieldProps extends Omit<React.ComponentProps<'textarea'>, 'value' | 'onInput' | 'onBlur'> {
  value: string;
  onType?: (text: string) => void;
  onSave: (text: string, before: string) => void;
}
/** A text box as tall as its text. With the focus in it, nothing from outside changes it. Enter keeps it. */
export function Field({ value, onType, onSave, ...rest }: FieldProps) {
  const el = useRef<HTMLTextAreaElement>(null);
  const before = useRef(value);
  useLayoutEffect(() => {
    const t = el.current!;
    if (t !== document.activeElement && t.value !== value) t.value = value;
    fit(t);
  });
  useLayoutEffect(() => {
    const look = new ResizeObserver(() => fit(el.current!));
    if (!FIELD_SIZING) look.observe(el.current!.parentElement!);
    return () => look.disconnect();
  }, []);
  return (
    <textarea
      {...rest}
      ref={el}
      rows={1}
      spellCheck={false}
      readOnly={reading()}
      defaultValue={value}
      onFocus={() => (before.current = value)}
      onInput={(e) => {
        fit(e.currentTarget);
        onType?.(e.currentTarget.value.replace(/\n/g, ' '));
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
        e.preventDefault();
        e.currentTarget.blur();
      }}
      onBlur={(e) => onSave(e.currentTarget.value, before.current)}
    />
  );
}

/** The note: plain text, with who wrote it and when. The same piece in a task and in a project. */
export function LeftNote({ left, task, text, nothing, save }: { left: LeftState; task?: Task; text: string; /** What to say instead of «no data». */ nothing?: string; save?: ((text: string) => void) | undefined }) {
  const l = leftText(left, task);
  return (
    <div className="left">
      <h4>{s.left.title}</h4>
      {save ? <Field aria-label={s.left.title} maxLength={LIMITS.note} placeholder={l.none ? `${nothing || l.text}. ${s.left.hint}` : s.left.hint} value={text} onSave={save} /> : <p className={l.none ? 'none' : ''}>{l.text}</p>}
      {l.by && <small>{l.by}</small>}
      {l.extra && (
        <small className="seen">
          {(left.state === 'stale' || (left.state === 'observed' && left.last.kind === 'commit')) && <Icon name="code" />}
          {l.extra}
        </small>
      )}
    </div>
  );
}

const stateMenu = (t: Task) => (e: React.MouseEvent<HTMLElement>) => showMenu(e.currentTarget.getBoundingClientRect(), stateItems(t));

function Meta({ task: t }: { task: Task }) {
  const late = t.due_date && opened(t) && days(t.due_date) > 0;
  if (external(t))
    return (
      <div className="d-meta">
        <span className="chip">
          <Icon name={stateIcon(t)} />
          {t.status}
        </span>
        {t.due_date && (
          <span className={late ? 'chip late' : 'chip'}>
            <Icon name="date" />
            {dueText(t.due_date)}
          </span>
        )}
      </div>
    );
  const labels = (e: React.MouseEvent<HTMLElement>) => labelPanel(e.currentTarget.getBoundingClientRect(), t.id);
  return (
    <div className="d-meta">
      <button type="button" className="chip d-state" aria-haspopup="menu" aria-label={s.task.state(t.status)} onClick={stateMenu(t)}>
        <Icon name={stateIcon(t)} />
        {t.status}
        <Icon name="down" />
      </button>
      <label className={late ? 'chip late' : 'chip'}>
        <Icon name="date" />
        {t.due_date ? dueText(t.due_date) : s.task.date}
        <input
          type="date"
          aria-label={s.task.date}
          value={t.due_date ?? ''}
          onClick={(e) => {
            // The whole chip opens the calendar of the system.
            try {
              e.currentTarget.showPicker();
            } catch {
              // It stays a field to write in.
            }
          }}
          onChange={(e) => setDue(t.id, e.target.value || null)}
        />
      </label>
      <button type="button" className="chip" aria-pressed={t.for_launch} onClick={() => setLaunch(t.id, !t.for_launch)}>
        <Icon name="launch" />
        {s.task.launch}
      </button>
      {t.labels.map((l) => (
        <button key={l.id} type="button" className="chip" aria-haspopup="dialog" onClick={labels}>
          <LabelTag label={l} />
        </button>
      ))}
      <button type="button" className="chip" aria-haspopup="dialog" onClick={labels}>
        <Icon name="tag" />
        {t.labels.length ? <span className="sr">{s.task.labels}</span> : s.task.label}
      </button>
    </div>
  );
}

function Stop({ task: t }: { task: Task }) {
  if (t.unblocked?.by_key && opened(t))
    return (
      <p className="d-block free">
        <Icon name="check" />
        <span>{s.block.freed(t.unblocked.by_key)}</span>
      </p>
    );
  if (!blocked(t)) return null;
  const by = !t.block!.reason && t.block!.by?.state === 'open' ? taskOf(t.block!.by.id) : undefined;
  return (
    <p className="d-block">
      <Icon name="block" />
      <span>
        {by ? (
          <>
            {s.block.lead}
            <button type="button" className="link" onClick={() => openCard(by.id)}>
              {by.key}, {by.title}
            </button>
          </>
        ) : (
          waitOf(t)
        )}
        <small>{s.block.since(since(t.block!.since))}</small>
      </span>
      {!external(t) && (
        <button type="button" className="chip" onClick={() => unblock(t.id)}>
          {s.block.lift}
        </button>
      )}
    </p>
  );
}

function Top({ task: t, left }: { task: Task; left?: LeftState }) {
  const up = taskOf(t.parent?.id) ?? t.parent;
  const away = external(t);
  return (
    <div className="d-top">
      {!up && t.external_parent_key && <p className="d-part">{s.jira.partOf(t.external_parent_key)}</p>}
      {up && (
        <p className="d-part">
          {t.key}, {s.task.part}{' '}
          <button type="button" className="link" onClick={() => openCard(up.id)}>
            {up.key}, {up.title}
          </button>
          {!away && (
            <button type="button" className="chip" onClick={() => toTask(t.id)}>
              {s.task.toTask}
            </button>
          )}
        </p>
      )}
      {away ? (
        <>
          <p className="d-title">{t.title}</p>
          <p className="d-jira">
            <Icon name="lock" />
            {s.jira.external}{' '}
            <button type="button" className="link" onClick={() => openInJira(t.id)}>
              {s.jira.open}
              <Icon name="out" />
            </button>
          </p>
        </>
      ) : (
        <Field className="d-title" aria-label={s.task.title} placeholder={s.task.title} maxLength={LIMITS.title} value={t.title} onType={(text) => typeTitle(t.id, text)} onSave={(_, before) => saveTitle(t.id, before)} />
      )}
      <Meta task={t} />
      <Stop task={t} />
      {t.closed_at && t.closed_by && (
        <p className="d-shut">
          {(t.category === 'done' ? s.task.finished : s.task.canceled)(who(t.closed_by).replace(s.app.you, t.closed_by.name), onDay(t.closed_at))}
          {t.evidence && `. ${t.evidence}`}
        </p>
      )}
      {left && <LeftNote left={left} task={t} text={t.note?.text ?? ''} save={(text) => setNote(t.id, text)} />}
    </div>
  );
}

/** Write and Enter, and the next one is ready. Pasting several lines makes several. */
function Subtasks({ task: t }: { task: Task }) {
  const kids = kidsOf(t.id);
  const [order, setOrder] = useState<string[] | null>(null);
  const now = useRef<string[]>([]);
  const list = useRef<HTMLUListElement>(null);
  const away = external(t);
  if (t.parent || (away && !kids.length)) return null;
  const [done, total] = doneOf(t.id);
  const shown = order ? order.flatMap((id) => kids.find((x) => x.id === id) ?? []) : kids;

  const add = (input: HTMLInputElement, lines: string[]) => {
    const titles = lines.map((x) => x.replace(/^\s*(?:[-*•]|\d+[.)])\s+(?:\[[ xX]?\]\s*)?/, '').trim()).filter(Boolean);
    if (!titles.length) return;
    input.value = '';
    void addSubtasks(t.id, titles).then(() => input.form?.scrollIntoView({ block: 'nearest' }));
  };
  const grab = (e: React.PointerEvent<HTMLElement>) => {
    const li = e.currentTarget.closest('li')!;
    const id = li.dataset.s!;
    e.preventDefault();
    li.setPointerCapture(e.pointerId);
    li.classList.add('lift');
    const start = (now.current = kids.map((x) => x.id));
    const items = () => [...list.current!.querySelectorAll<HTMLElement>('li')];
    li.onpointermove = (x) => {
      const to = now.current.indexOf(items().find((o) => o !== li && x.clientY > o.offsetTop - list.current!.offsetTop + list.current!.getBoundingClientRect().top && x.clientY < o.offsetTop - list.current!.offsetTop + list.current!.getBoundingClientRect().top + o.offsetHeight)?.dataset.s ?? '');
      if (to < 0) return;
      const next = now.current.filter((o) => o !== id);
      next.splice(to, 0, id);
      now.current = next;
      flip(items(), () => flushSync(() => setOrder(next)), { spring: SPRING.quick });
    };
    li.onpointerup = li.onpointercancel = () => {
      li.onpointermove = li.onpointerup = li.onpointercancel = null;
      li.classList.remove('lift');
      const i = now.current.indexOf(id);
      if (now.current.join() !== start.join()) orderSub(id, now.current[i + 1] ? { before: now.current[i + 1]! } : { after: now.current[i - 1]! }, now.current);
      setOrder(null);
    };
  };

  return (
    <section className="d-subs" aria-label={s.task.subtasks}>
      <h4>
        {s.task.subtasks}
        <span className="num">{total ? (away ? s.jira.mine(done, total) : done === total && opened(t) ? s.task.allReady : s.task.doneOf(done, total)) : ''}</span>
      </h4>
      <ul ref={list}>
        {shown.map((x) => (
          <li key={x.id} data-s={x.id} className={x.category}>
            {!away && (
              <button type="button" className="grip" tabIndex={-1} aria-hidden="true" onPointerDown={grab}>
                <Icon name="grip" />
              </button>
            )}
            <button
              type="button"
              className="st"
              disabled={away}
              aria-haspopup="menu"
              aria-label={s.task.changeState(x.status)}
              onClick={(e) => showMenu(e.currentTarget.getBoundingClientRect(), [...stateItems(x), null, { name: s.menu.cancelSub, run: () => pickState(x.id, 'canceled') }])}
            >
              <Icon name={stateIcon(x)} />
            </button>
            <button type="button" className="go" onClick={() => openCard(x.id)}>
              <span>{x.title}</span>
              {blocked(x) && <Icon name="block" />}
              {x.for_launch && <Icon name="launch" />}
              <small className="num">{x.key}</small>
            </button>
          </li>
        ))}
      </ul>
      {!away && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const input = e.currentTarget.querySelector('input')!;
            add(input, [input.value]);
          }}
        >
          <Icon name="plus" />
          <input
            placeholder={s.task.addSubtask}
            aria-label={s.task.addSubtask}
            autoComplete="off"
            enterKeyHint="next"
            readOnly={reading()}
            onPaste={(e) => {
              const lines = e.clipboardData.getData('text').split(/\r?\n/).filter((x) => x.trim());
              if (lines.length < 2) return;
              e.preventDefault();
              add(e.currentTarget, [e.currentTarget.value, ...lines]);
            }}
            onBlur={(e) => add(e.currentTarget, [e.currentTarget.value])}
          />
        </form>
      )}
    </section>
  );
}

/** «Copiar para retomar»: a phrase to paste where he works. The button says it was copied. */
function Copy({ id }: { id: string }) {
  const [copied, setCopied] = useState(0);
  return (
    <button
      type="button"
      className={copied ? 'copy ok' : 'copy'}
      title={s.task.copyTitle}
      onClick={() => {
        void resume(id);
        clearTimeout(copied);
        setCopied(window.setTimeout(() => setCopied(0), 1800));
      }}
    >
      <Icon name={copied ? 'check' : 'copy'} />
      {copied ? s.task.copied : s.task.copy}
    </button>
  );
}

/** While something passes under the header, a thin line keeps it apart. */
const under = (e: React.UIEvent<HTMLElement>) => e.currentTarget.previousElementSibling?.classList.toggle('under', e.currentTarget.scrollTop > 1);

const Shut = () => (
  <button type="button" className="tool" aria-label={s.app.close} title={s.task.closeTitle} onClick={() => closeCard()}>
    <Icon name="x" />
  </button>
);
/** A task of «Por ordenar» lacks only its place: «Mover a…», also with M. */
function Give() {
  const on = useSyncExternalStore(popups.subscribe, () => { const p = popups.get(); return p?.kind === 'panel' && p.label === s.sort.giveLabel; });
  // A press while it is open only closes it.
  const was = useRef(false);
  return (
    <button
      type="button"
      className="d-give"
      aria-haspopup="dialog"
      aria-expanded={on}
      aria-keyshortcuts="M"
      title={s.sort.giveTitle}
      onPointerDown={() => (was.current = on)}
      onClick={(e) => (was.current ? ((was.current = false), closePopup()) : giveProject(e.currentTarget))}
    >
      {s.sort.give}
      <kbd aria-hidden="true">M</kbd>
    </button>
  );
}
function ProjectLink({ task: t }: { task: Task }) {
  const project = viewOf(t.project_id)?.project;
  return (
    <>
      {project && (
        <button type="button" className="link" onClick={() => pick([project.id], 'home')}>
          <Logo project={project} size={20} />
          <span>{project.name}</span>
        </button>
      )}
      {inInbox(t) && <Give />}
      <span className="d-key num">{t.key}</span>
      <span className="grow" />
    </>
  );
}

/** A task of Jira: what arrived of it, and the way there. */
function Away({ task: t }: { task: Task }) {
  const item = jiraItemOf(t);
  return (
    <div className="d-in">
      <header>
        <ProjectLink task={t} />
        <Copy id={t.id} />
        <Shut />
      </header>
      <div className="d-scroll" onScroll={under}>
        {item && S.jira ? (
          <JiraTask task={t} item={item} />
        ) : (
          <>
            <Top task={t} />
            <Subtasks task={t} />
          </>
        )}
      </div>
    </div>
  );
}

function Inside({ task: t }: { task: Task }) {
  const { data } = useQuery({ queryKey: ['task', t.id], queryFn: () => api().task(t.id), enabled: !S.offline }, details);
  const text = useRef<EditorHandle>(null);
  const say = useRef<EditorHandle>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const description = useDocument(data?.description, text);
  const [comments, add] = useTalk(data?.comments);
  const project = viewOf(t.project_id)?.project;
  const place: Place = { type: 'task', id: t.id, space: project?.space_id ?? '' };
  const past = S.past?.id === t.id;
  const left = data && data.task.note?.at === t.note?.at ? data.left : leftState(t);
  return (
    <div
      className={past ? 'd-in r3-in' : 'd-in'}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        // Outside a text, a file is a comment.
        if (e.defaultPrevented || !e.dataTransfer.files.length) return;
        e.preventDefault();
        if (!denied()) say.current?.addFiles([...e.dataTransfer.files]);
      }}
    >
      <header className={inInbox(t) ? 'sorting' : undefined}>
        <ProjectLink task={t} />
        <Copy id={t.id} />
        <button
          type="button"
          className="tool"
          aria-label={s.task.more}
          title={s.task.more}
          aria-haspopup="menu"
          onClick={(e) => {
            const at = e.currentTarget.getBoundingClientRect();
            showMenu(at, taskItems(t.id, () => at).slice(1));
          }}
        >
          <Icon name="more" />
        </button>
        <Shut />
      </header>
      <div className="d-scroll" ref={scroll} onScroll={under}>
        <Top task={t} left={left} />
        <Subtasks task={t} />
        <div className="d-desc">
          {data && (
            <MarkdownEditor
              ref={text}
              value={description.value}
              label={s.task.description}
              hint={s.task.description}
              readOnly={reading()}
              onChange={description.save}
              space={place.space}
              files={description.files}
              onFiles={description.leaveFiles}
              onError={failed}
              onFocus={(on) => on || description.leave()}
              clashes={description.clashes}
              onClashes={description.keep}
              guard={(body) => (
                <Guard doc={data.description.id} body={description.value} space={place.space} task>
                  {body}
                </Guard>
              )}
            />
          )}
        </div>
        {data && (
          <Attach editor={text}>
            <WritingLine doc={data.description.id} what={() => void openTaskPast(t.id, true)} task />
          </Attach>
        )}
        <section className="d-talk" aria-label={s.task.comments}>
          <Talk comments={comments} place={place} />
        </section>
      </div>
      {past && <TaskPast task={t} data={data} />}
      <Composer
        place={place}
        editor={say}
        sent={(c) => {
          if (c) add(c);
          scroll.current!.scrollTop = scroll.current!.scrollHeight;
        }}
      />
    </div>
  );
}

export function Detail() {
  const t = taskOf(S.panel);
  return (
    <section id="detail" tabIndex={-1} aria-label={t?.title} hidden={!t}>
      {t && (external(t) ? <Away key={t.id} task={t} /> : <Inside key={t.id} task={t} />)}
    </section>
  );
}
