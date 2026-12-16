import { LIMITS, type Page, type Project as Data, type ProjectOverview, type Task } from '@task-board/core';
import { EASE, MS } from '@task-board/tokens';
import { useQuery } from '@tanstack/react-query';
import { useLayoutEffect, useRef } from 'react';
import { flushSync } from 'react-dom';
import { addTask, enter, patchProject, setProjectNote } from '../actions.ts';
import { blocked, doneOf, half, launchOf, leftState, leftText, missing, newsOf, opened, tasksOf, unconnected, viewOf, who, waitOf } from '../derive.ts';
import { openCard } from '../detail.ts';
import { useDocument } from '../documents.ts';
import { MarkdownEditor, type EditorHandle } from '../editor/MarkdownEditor.tsx';
import { Icon } from '../icons.tsx';
import { lastInputWasKeyboard } from '../menu.ts';
import { reduced } from '../motion.ts';
import { reading, S, update } from '../store.ts';
import { s } from '../strings/index.ts';
import { api, details, failed, send } from '../sync.ts';
import { dateOf, days, level, short } from '../words.ts';
import { LeftNote } from './Detail.tsx';
import { projectMenu } from './ListMenus.tsx';
import { iconPanel, logoPanel, logosToPick } from './Panels.tsx';
import { Past, Versions } from './Past.tsx';
import { Logo, Picture, stateIcon } from './Pieces.tsx';
import { Sort } from './Sort.tsx';
import { Sprint } from './Sprint.tsx';
import { Attach, Composer, Talk, useTalk, type Place } from './Talk.tsx';
import { Guard, PageMeta } from './Writing.tsx';

/** One line of plain text, written where it is read. */
function Line({ as: Tag = 'p', value, label, save, next, limit = LIMITS.shortText, ...rest }: { as?: 'p' | 'h2'; value: string; label: string; save: (text: string) => void; next?: () => void; limit?: number; id?: string; className?: string; 'data-pf'?: string }) {
  const el = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (el.current !== document.activeElement && el.current!.textContent !== value) el.current!.textContent = value;
  }, [value]);
  return (
    <Tag
      {...rest}
      ref={el as never}
      contentEditable={reading() ? false : 'plaintext-only'}
      suppressContentEditableWarning
      role="textbox"
      aria-label={label}
      spellCheck={false}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
        e.preventDefault();
        e.currentTarget.blur();
        next?.();
      }}
      onBlur={(e) => {
        const text = (e.currentTarget.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, limit);
        if (e.currentTarget.textContent !== text) e.currentTarget.textContent = text;
        if (text !== value) save(text);
      }}
    />
  );
}

const open = (t: Task) => (e: React.MouseEvent<HTMLElement>) => openCard(t.id, { source: e.currentTarget });

function Launch({ project }: { project: Data }) {
  const list = launchOf(project.id);
  const left = missing(project.id);
  const end = (t: Task) => {
    const [done, total] = doneOf(t.id);
    if (!t.closed_at || !t.closed_by) return total ? s.task.doneOf(done, total) : t.category === 'doing' ? s.project.doing : '';
    const text = s.left.by(who(t.closed_by), s.date.brief(dateOf(t.closed_at)));
    return t.category === 'canceled' ? s.project.canceled(text) : text;
  };
  // What another tool fills is made there.
  const own = project.origin === 'local';
  if (!own && !list.length) return null;
  return (
    <section className="p-launch" aria-label={s.home.launch}>
      <h3>{!list.length ? s.home.launch : (left ? s.home.missing(left) : s.home.ready) + s.home.toLaunch}</h3>
      <ul>
        {list.map((t) => {
          const small = blocked(t) ? waitOf(t) : t.closed_at ? (t.evidence ?? t.note?.text) : '';
          return (
            <li key={t.id} className={t.category}>
              <button type="button" className={S.sel.includes(t.id) ? 'sel' : ''} data-open={t.id} onClick={open(t)}>
                <Icon name={blocked(t) ? 'block' : stateIcon(t)} />
                <span>
                  <span>{t.title}</span>
                  {small && <small>{small}</small>}
                </span>
                <small className="num">{end(t)}</small>
              </button>
            </li>
          );
        })}
      </ul>
      {own && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const input = e.currentTarget.querySelector('input')!;
            const title = input.value.trim();
            if (!title) return;
            input.value = '';
            void addTask({ project: project.id, title, for_launch: true });
          }}
        >
          <Icon name="plus" />
          <input placeholder={s.project.launchHint} aria-label={s.project.launchLabel} autoComplete="off" maxLength={LIMITS.title} readOnly={reading()} />
        </form>
      )}
    </section>
  );
}

function Notes({ place }: { place: Place }) {
  const talk = useQuery({ queryKey: ['comments', place.type, place.id], queryFn: () => api().comments(place.type, place.id), enabled: !S.offline }, details);
  const say = useRef<EditorHandle>(null);
  const [comments, add] = useTalk(talk.data);
  return (
    <section className="p-talk">
      <h3>{s.project.notes}</h3>
      <div className="d-talk">
        <Talk comments={comments} place={place} />
      </div>
      <Composer
        place={place}
        editor={say}
        sent={(c) => {
          if (c) add(c);
          document.querySelector('.p-talk .d-say')?.scrollIntoView({ block: 'nearest' });
        }}
      />
    </section>
  );
}

/** Free text and notes: the same at the bottom of the main page and of the others. */
function Body({ page, place, text }: { page: Page | undefined; place: Place; text: React.RefObject<EditorHandle | null> }) {
  const documentId = page?.document_id;
  const time = !!S.time && S.time.doc === documentId;
  const doc = useQuery({ queryKey: ['document', documentId], queryFn: () => api().document(documentId!), enabled: !!documentId && !S.offline }, details);
  const { value, clashes, save, leave, keep, files, leaveFiles } = useDocument(doc.data, text);
  return (
    <>
      {page && <PageMeta page={page} by={doc.data && (!page.is_home || doc.data.body || doc.data.version > 1) ? { author: doc.data.updated_by, at: doc.data.updated_at } : null} />}
      <div className="p-body">
        {doc.data && (
          <MarkdownEditor
            ref={text}
            value={value}
            label={s.project.text}
            readOnly={reading()}
            onChange={save}
            space={place.space}
            files={files}
            onFiles={leaveFiles}
            onError={failed}
            onFocus={(on) => on || leave()}
            clashes={clashes}
            onClashes={keep}
            guard={(body) => (
              <Guard doc={doc.data.id} body={value} space={place.space}>
                {body}
              </Guard>
            )}
          />
        )}
      </div>
      {time && <Past />}
      <Attach editor={text} />
      <Notes place={place} />
    </>
  );
}

function Mini({ task: t }: { task: Task }) {
  return (
    <button type="button" className={`mini s${level(days(newsOf(t)))}${S.sel.includes(t.id) ? ' sel' : ''}`} data-open={t.id} onClick={open(t)}>
      <Icon name={blocked(t) ? 'block' : stateIcon(t)} />
      <span>
        {t.title}
        {half(t) && <small>{blocked(t) ? waitOf(t) : leftText(leftState(t), t).text}</small>}
      </span>
      <span className="num">{short(newsOf(t))}</span>
    </button>
  );
}

export function openPage(id: string | null): void {
  flushSync(() => update(() => (S.page = id)));
  document.getElementById('project')!.scrollTop = 0;
  if (!reduced() && !lastInputWasKeyboard()) document.querySelector('#project article')?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: MS.short, easing: EASE.out });
}

const fanIn = (el: HTMLElement | null) => void (el && !reduced() && el.animate([{ opacity: 0, transform: 'translateX(-8px)' }, { opacity: 1, transform: 'none' }], { duration: MS.mid, easing: EASE.out }));

function ProjectPage({ view }: { view: ProjectOverview }) {
  const { project } = view;
  const { data } = useQuery({ queryKey: ['project', project.id], queryFn: () => api().project(project.id), enabled: !S.offline }, details);
  const text = useRef<EditorHandle>(null);
  /** Its tasks come from Jira: the page is the sprint. */
  const away = project.origin === 'jira';
  const place: Place = { type: 'project', id: project.id, space: project.space_id };
  const pages = data?.pages ?? [];
  const logos = logosToPick(project, data?.icon_options);
  const page = pages.find((x) => x.id === S.page && !x.is_home);
  const home = pages.find((x) => x.is_home);
  const again = () => details.invalidateQueries({ queryKey: ['project', project.id] });
  const tasks = tasksOf(project.id).filter((t) => !t.parent && !t.for_launch);
  const newest = (a: Task, b: Task) => (newsOf(a) < newsOf(b) ? 1 : -1);
  const rest = [
    ...tasks.filter(opened).sort((a, b) => Number(half(b)) - Number(half(a)) || newest(a, b)),
    ...tasks
      .filter((t) => t.category === 'done')
      .sort(newest)
      .slice(0, 4),
  ];
  return (
    <>
      {page ? (
        <article key={page.id} className="pg">
          <button type="button" className="link" onClick={() => openPage(null)}>
            <Icon name="back" />
            {project.name}
          </button>
          <Line as="h2" id="p-name" label={s.project.pageTitle} limit={LIMITS.title} value={page.title} save={(title) => void send('patchPage', page.id, { title: title || s.app.untitled }).then(again, failed)} next={() => text.current?.focus()} />
          <Body page={page} place={{ type: 'page', id: page.id, space: project.space_id }} text={text} />
        </article>
      ) : (
        <article key={project.id}>
          <header className="p-head">
            <button type="button" id="p-logo" aria-haspopup="dialog" aria-label={s.icon.change(project.name)} title={s.icon.changeTitle} onClick={(e) => (logos.length ? logoPanel(e.currentTarget.getBoundingClientRect(), project.id, logos) : iconPanel(e.currentTarget.getBoundingClientRect(), project.id))}>
              <Logo project={project} size={56} />
            </button>
            <div>
              <h2 id="p-name">{project.name}</h2>
              <Line className="p-what" data-pf="what" label={s.project.what} value={project.summary} save={(summary) => patchProject(project.id, { summary })} />
            </div>
            {logos.length > 0 && (
              <button type="button" className="r3-fan" ref={fanIn} aria-haspopup="dialog" onClick={(e) => logoPanel(e.currentTarget.getBoundingClientRect(), project.id, logos)}>
                <span>
                  {logos.map((x) => (
                    <Picture key={x.id} id={x.id} fallback="" />
                  ))}
                </span>
                {s.icon.pick}
              </button>
            )}
            <button type="button" className="tool p-more" aria-haspopup="menu" aria-label={s.list.optionsOf(project.name)} title={s.list.projectOptions} onClick={(e) => projectMenu(project.id, e.currentTarget.getBoundingClientRect(), true)}>
              <Icon name="more" />
            </button>
          </header>
          {away ? (
            <>
              <Sprint />
              <Notes place={place} />
            </>
          ) : project.is_inbox ? (
            <Sort project={project} />
          ) : (
            <>
              <div className="p-left">
                <LeftNote left={project.note ? (view.left_task ? { state: 'current', note: project.note } : view.left) : view.left_task ? { state: 'none' } : view.left} text={project.note?.text ?? ''} nothing={unconnected(project)} save={(note) => note.trim() !== (project.note?.text ?? '') && setProjectNote(project.id, note)} />
              </div>
              <Launch project={project} />
              <div className="p-two">
                <section>
                  <h3>{s.project.goal}</h3>
                  <Line data-pf="goal" label={s.project.goal} value={project.goal} save={(goal) => patchProject(project.id, { goal })} />
                </section>
                <section>
                  <h3>{s.project.audience}</h3>
                  <Line data-pf="who" label={s.project.audience} value={project.audience} save={(audience) => patchProject(project.id, { audience })} />
                </section>
              </div>
              <Body page={home} place={place} text={text} />
            </>
          )}
        </article>
      )}
      {S.time && S.time.doc === (page ?? home)?.document_id && <Versions key={S.time.doc} />}
      {!away && !(project.is_inbox && !page) && <aside>
        <section>
          {rest.length > 0 && <h3>{launchOf(project.id).length ? s.project.otherTasks : s.project.tasks}</h3>}
          {rest.map((t) => (
            <Mini key={t.id} task={t} />
          ))}
          <button type="button" className="mini add" data-view="board">
            <Icon name="grid" />
            <span>{s.project.seeBoard}</span>
          </button>
        </section>
        <section>
          <h3>{s.project.pages}</h3>
          {pages
            .filter((x) => !x.is_home)
            .map((x) => (
              <button key={x.id} type="button" className="mini pgl" aria-current={x === page ? 'page' : undefined} onClick={() => openPage(x.id)}>
                <Icon name="doc" />
                <span>{x.title || s.app.untitled}</span>
              </button>
            ))}
          <button
            type="button"
            className="mini add"
            aria-disabled={reading()}
            onClick={() =>
              void send('createPage', project.id, { title: s.project.newPage })
                .then(async (made) => {
                  await again();
                  openPage(made.id);
                  const title = document.getElementById('p-name')!;
                  title.focus();
                  getSelection()?.selectAllChildren(title);
                })
                .catch(failed)
            }
          >
            <Icon name="plus" />
            <span>{s.project.newPage}</span>
          </button>
        </section>
      </aside>}
    </>
  );
}

export function Project() {
  const view = S.pick.length === 1 ? viewOf(S.pick[0]) : undefined;
  return view && <ProjectPage key={view.project.id} view={view} />;
}

enter.from = (from) => {
  document.getElementById('project')!.scrollTop = 0;
  enter.logo(from);
};
enter.logo = (from) => {
  const logo = document.querySelector('#p-logo .logo');
  if (!from?.width || !logo) return;
  const to = logo.getBoundingClientRect();
  logo.animate([{ transform: `translate(${from.left - to.left}px,${from.top - to.top}px) scale(${from.width / to.width})` }, { transform: 'none' }], { duration: MS.long, easing: EASE.move });
};
