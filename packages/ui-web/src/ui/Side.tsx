import { escKey, FILTER_IC, unfilter } from '../center.ts';
import type { ProjectOverview, Space } from '@task-board/core';
import { useQuery } from '@tanstack/react-query';
import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { blocked, firstOf, half, hitProject, jiraItemOf, jiraMine, lastOf, launchOf, leadOf, missing, nextOf, pickedSpace, projectsIn, quietOf, tasksOf, opened, unconnected, waiting, waitOf, where } from '../derive.ts';
import { ageClass, daysIn, laneColumns } from '../lane.ts';
import { Icon } from '../icons.tsx';
import { answer, askIn, bringBack, newFolder, named, readShelf, setFold } from '../list.ts';
import { showPanel } from '../menu.ts';
import { S } from '../store.ts';
import { s } from '../strings/index.ts';
import { details, linked } from '../sync.ts';
import { ago, atTime, days, dueText } from '../words.ts';
import { folderMenu, projectMenu } from './ListMenus.tsx';
import { quickAdd } from './Panels.tsx';
import { Dot, Logo, stateIcon, Swap } from './Pieces.tsx';
import { newProject } from './ProjectForm.tsx';
import { LifeSection } from './Life.tsx';
import { closeLife } from '../life.ts';

const WAIT = 120;
/** The focus went somewhere else in the window, not to another app. */
const left = (run: () => void) => setTimeout(() => document.hasFocus() && run(), WAIT);

/** What to do next in the project. With nothing to do, what is known about it. */
function Next({ p }: { p: ProjectOverview }) {
  const { project } = p;
  if (S.jira?.project_id === project.id && S.jira.error) return <span className="warn">{(S.jira.error === 'key' ? s.jira.keyDown : s.jira.down)(s.jira.since(atTime(S.jira.read_at)))}</span>;
  const none = unconnected(project) || (project.is_inbox && s.home.unsorted(tasksOf(project.id).filter((t) => !t.parent && opened(t)).length));
  if (none) return <span className="none">{none}</span>;
  // In Jira: his task that has been longest where it is.
  const long = S.jira?.project_id === project.id ? jiraMine().filter((x) => x.category === 'doing' && jiraItemOf(x)).sort((a, b) => daysIn(jiraItemOf(b)!) - daysIn(jiraItemOf(a)!))[0] : undefined;
  if (long) {
    const item = jiraItemOf(long)!;
    const n = daysIn(item);
    const lanes = laneColumns(S.jira!);
    return (
      <>
        <Icon name="doing" />
        <span className="now">
          {long.title}{' '}
          <i className={ageClass(n) || undefined} title={s.jira.inColumn(lanes.columns[lanes.at(item)]?.name ?? item.status, n)}>
            {s.jira.lasts(n)}
          </i>
        </span>
      </>
    );
  }
  const t = nextOf(project.id);
  if (!t) return <span className="none">{firstOf(project.note?.text ?? '') || firstOf(project.summary) || s.home.noTasks}</span>;
  const stuck = blocked(t);
  const due = !stuck && t.due_date && days(t.due_date) >= -7 ? t.due_date : null;
  return (
    <>
      <Icon name={stuck ? 'block' : half(t) ? 'doing' : stateIcon(t)} />
      <span className={stuck ? 'wait' : half(t) ? 'now' : ''}>
        {t.title}
        {stuck && <i> {waitOf(t)}</i>}
        {due && <i className={days(due) > 0 ? 'late' : ''}> {dueText(due)}</i>}
      </span>
    </>
  );
}

/** A task, written where what is next is read. */
function Ask({ p }: { p: ProjectOverview }) {
  const { id, name, is_inbox } = p.project;
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => input.current!.focus({ preventScroll: true }), []);
  return (
    <input
      ref={input}
      className="r-ask"
      name="title"
      autoComplete="off"
      maxLength={200}
      placeholder={is_inbox || nextOf(id) ? s.app.newTask : s.list.what}
      aria-label={s.list.addTaskTo(name)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key !== 'Enter' && e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        answer(id, e.key === 'Enter' ? e.currentTarget.value : '');
      }}
      onBlur={(e) => {
        const box = e.currentTarget;
        left(() => S.ask === id && document.activeElement !== box && !box.value.trim() && askIn(null));
      }}
    />
  );
}

/** From this many marks on they read as a barcode: one bar in three parts says the same. */
const MANY = 12;
type Mark = 'on' | 'half' | '';
function Marks({ marks }: { marks: Mark[] }) {
  if (marks.length < MANY)
    return (
      <span className="ticks" aria-hidden="true">
        {marks.map((c, i) => (
          <i key={i} className={c || undefined} />
        ))}
      </span>
    );
  const parts = (['on', 'half', ''] as const).map((c) => [c, marks.filter((x) => x === c).length] as const).filter(([, n]) => n > 0);
  return (
    <span className="ticks long" aria-hidden="true">
      {parts.map(([c, n]) => (
        <i key={c || 'off'} className={c || undefined} style={{ flexGrow: n }} />
      ))}
    </span>
  );
}

function Launch({ p }: { p: ProjectOverview }) {
  // In Jira, «Para lanzar» is the sprint: one mark per task of his, filled when done, half when it moves.
  const sprint = S.jira?.project_id === p.project.id && S.jira.sprints.length ? jiraMine().map((t) => t.category) : [];
  if (sprint.length) {
    const order = { done: 0, doing: 1, todo: 2, backlog: 2, canceled: 3 };
    sprint.sort((a, b) => order[a] - order[b]);
    return (
      <>
        <Marks marks={sprint.map((c) => (c === 'done' ? 'on' : c === 'doing' ? 'half' : ''))} />
        <span className="num">
          {s.jira.ofSprintShort(sprint.filter((c) => c === 'done').length, sprint.length)}
          <u>{s.jira.ofSprintRest}</u>
        </span>
      </>
    );
  }
  const list = launchOf(p.project.id).filter((t) => t.category !== 'canceled');
  if (!list.length) return p.project.status === 'live' ? <span>{s.home.live}</span> : null;
  const done = list.filter((t) => t.category === 'done').length;
  const open = missing(p.project.id);
  return (
    <>
      <Marks marks={list.map((_, i) => (i < done ? 'on' : ''))} />
      <span className="num">
        {open ? s.home.missing(open) : s.home.ready}
        <u>{s.home.toLaunch}</u>
      </span>
    </>
  );
}

/** The corner that shows up under the pointer: add something here, and everything else. */
function Corner({ add, options, menu }: { add?: { title: string; label: string; run: () => void } | undefined; options: string; menu: (at: DOMRect) => void }) {
  return (
    <span className="r-do">
      {add && (
        <button type="button" tabIndex={-1} title={add.title} aria-label={add.label} onClick={add.run}>
          <Icon name="plus" />
        </button>
      )}
      <button type="button" tabIndex={-1} title={s.list.options} aria-label={options} aria-haspopup="menu" onClick={(e) => menu(e.currentTarget.getBoundingClientRect())}>
        <Icon name="more" />
      </button>
    </span>
  );
}

/** How many wait in «Por ordenar»: it reminds him without rushing him. */
function Waiting({ id }: { id: string }) {
  const n = waiting(id).length;
  return (
    <span className="r-n num" aria-hidden="true" hidden={!n}>
      {n || ''}
    </span>
  );
}

function Row({ p }: { p: ProjectOverview }) {
  const { id, name, origin, is_inbox } = p.project;
  // Inside Vida no project is chosen: the choice waits for him to come back.
  const away = where() === 'life';
  const on = !away && S.pick.includes(id);
  const some = !away && S.pick.length > 0;
  const last = lastOf(p);
  const home = where() === 'home';
  const asks = home && S.ask === id;
  return (
    <div
      className={`row s${Math.min(quietOf(p), 1)}${on ? ' on' : some ? ' off' : ''}${asks ? ' asks' : ''}${S.lift?.id === id ? ' lifted' : ''}${S.over === id ? ' over' : ''}`}
      data-p={id}
      role="link"
      tabIndex={-1}
      aria-current={on}
      title={home ? undefined : name}
    >
      <span className="r-id">
        <Logo project={p.project} size={24} />
        <span className="r-name">{name}</span>
        {is_inbox && <Waiting id={id} />}
        <button type="button" className="r-add" tabIndex={-1} data-add={id} aria-pressed={on} aria-label={on ? s.home.remove(name) : s.home.add(name)} title={on ? s.home.removeTitle : some ? s.home.addTitle : s.home.firstTitle}>
          <Icon name={on ? 'check' : 'plus'} />
        </button>
      </span>
      <span className="r-next">{asks ? <Ask p={p} /> : <Next p={p} />}</span>
      <span className="r-launch">{!is_inbox && <Launch p={p} />}</span>
      <span className="r-news num">
        <span>
          {last && ago(last)}
          {S.rowMarks.has(id) && <Dot />}
        </span>
        <Corner add={origin === 'local' ? { title: s.list.addTask, label: s.list.addTaskTo(name), run: () => (home ? askIn(id) : quickAdd(id)) } : undefined} options={s.list.optionsOf(name)} menu={(at) => projectMenu(id, at, true)} />
      </span>
    </div>
  );
}

/** Where the project he is naming will be. */
function DraftRow() {
  const { name, icon } = S.draft!;
  return (
    <div className="row draft">
      <span className="r-id">
        {name || icon.emoji || icon.attachment_id ? (
          <Logo project={{ id: '', name, icon }} size={24} />
        ) : (
          <span className="logo blank">
            <Icon name="image" />
          </span>
        )}
        <span className={`r-name${name ? '' : ' none'}`}>{name || s.list.newProject}</span>
      </span>
    </div>
  );
}

function FolderName({ name }: { name: string }) {
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    input.current!.focus({ preventScroll: true });
    input.current!.select();
  }, []);
  return (
    <>
      <span className="f-ic">
        <Icon name="folder" />
      </span>
      <input
        ref={input}
        className="f-in"
        name="folder"
        autoComplete="off"
        spellCheck={false}
        maxLength={40}
        defaultValue={name}
        aria-label={s.list.folderName}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || (e.key !== 'Enter' && e.key !== 'Escape')) return;
          e.preventDefault();
          e.stopPropagation();
          if (!named(e.key === 'Enter' ? e.currentTarget.value : '')) e.currentTarget.select();
        }}
        onBlur={(e) => {
          const box = e.currentTarget;
          const mine = S.naming;
          left(() => S.naming === mine && document.activeElement !== box && named(box.value, true));
        }}
      />
    </>
  );
}

function Folder({ space, list, searching }: { space: Pick<Space, 'id' | 'name' | 'agents_can_read'>; list: ProjectOverview[]; searching: boolean }) {
  const { id, name } = space;
  const naming = S.naming?.id === id;
  const shut = S.fold.has(id) && !searching;
  const draft = S.draft?.space === id;
  const carried = S.lift?.kind === 'folder';
  return (
    <section data-area={id}>
      <h3 data-folder={id} className={`${shut ? 'shut' : ''}${S.lift?.id === id ? ' lifted' : ''}${S.over === id ? ' over' : ''}`}>
        {naming ? (
          <FolderName name={name} />
        ) : (
          <>
            <button type="button" className="f-ic" aria-expanded={!shut} aria-label={s.list.fold(name, shut)} title={s.list.fold(name, shut)} disabled={searching} onClick={() => setFold(id, !shut)}>
              <Icon name="folder" />
              <Icon name="down" className="ch" />
            </button>
            <button type="button" className="f-name" data-area={id} title={s.home.only(name)} aria-pressed={pickedSpace()?.id === id}>
              {name}
            </button>
            {shut && <span className="f-n num">{list.length}</span>}
            {!space.agents_can_read && (
              <span className="f-eye" title={s.list.unseen}>
                <Icon name="unseen" />
                <span className="sr">{s.list.unseen}</span>
              </span>
            )}
            <Corner add={{ title: s.list.addProject, label: s.list.addProjectTo(name), run: () => newProject(id) }} options={s.list.optionsOf(name)} menu={(at) => folderMenu(id, at, true)} />
          </>
        )}
      </h3>
      <div className="rows" hidden={shut || carried}>
        {list.map((p) => (
          <Row key={p.project.id} p={p} />
        ))}
        {draft && <DraftRow />}
        {!list.length && !draft && !naming && (
          <p className="f-bare">
            <span>
              {s.list.empty}{' '}
              <button type="button" className="link" onClick={() => newProject(id)}>
                {s.list.emptyMake}
              </button>
            </span>
          </p>
        )}
      </div>
    </section>
  );
}

const useShelf = () => {
  const { data } = useQuery({ queryKey: ['shelf'], queryFn: readShelf, enabled: S.mode === 'ready' && linked() }, details);
  return { folders: data?.folders ?? [], projects: data?.projects ?? [] };
};

function Shelf({ close }: { close: () => void }) {
  const { folders, projects } = useShelf();
  const row = (kind: 'folder' | 'project', id: string, name: string, what: string, face: ReactNode, first: boolean) => (
    <div className="sh" key={id}>
      {face}
      <span>
        <b>{name}</b>
        <small>{what}</small>
      </span>
      <button
        type="button"
        className="btn"
        autoFocus={first}
        aria-label={s.list.bringBackName(name)}
        onClick={() => {
          close();
          void bringBack(kind, id, name);
        }}
      >
        {s.list.bringBack}
      </button>
    </div>
  );
  return (
    <div className="box shelf">
      <p>{s.list.shelf}</p>
      {folders.map((x, i) =>
        row(
          'folder',
          x.id,
          x.name,
          s.list.projects(x.projects),
          <span className="logo glyph">
            <Icon name="folder" />
          </span>,
          !i,
        ),
      )}
      {projects.map(({ project, tasks }, i) => row('project', project.id, project.name, s.list.tasks(tasks), <Logo project={project} size={24} />, !i && !folders.length))}
    </div>
  );
}

function Foot() {
  const { folders, projects } = useShelf();
  const n = folders.length + projects.length;
  return (
    <div className="side-foot">
      <button type="button" title={s.list.newProject} onClick={() => newProject()}>
        <Icon name="plus" />
        <span>{s.list.newProject}</span>
      </button>
      <button type="button" title={s.list.newFolder} onClick={newFolder}>
        <Icon name="folder" />
        <span>{s.list.newFolder}</span>
      </button>
      {n > 0 && (
        <button type="button" title={s.list.shelf} aria-haspopup="dialog" onClick={(e) => showPanel(e.currentTarget.getBoundingClientRect(), s.list.shelf, (close) => <Shelf close={close} />)}>
          <Icon name="shelf" />
          <span>{s.list.shelf}</span> <span className="num">{n}</span>
        </button>
      )}
    </div>
  );
}

/** The widest «Sigue» of the rows, as it would be with all the room: the columns after it go right next to it. */
function widestNext(side: HTMLElement): number {
  let max = 0;
  for (const cell of side.querySelectorAll<HTMLElement>('.row:not(.head, .asks, .draft) > .r-next')) {
    const parts = [...cell.children] as HTMLElement[];
    let width = Math.max(0, parts.length - 1) * 6;
    for (const part of parts) {
      // A text cut with «…» still has its whole width in its range.
      const range = document.createRange();
      range.selectNodeContents(part);
      width += Math.max(part.getBoundingClientRect().width, range.getBoundingClientRect().width);
    }
    max = Math.max(max, width);
  }
  return Math.ceil(max) + 2;
}

/** In a very wide window «Para lanzar» and «Se movió» stay close to what they tell about; the room left goes at the end. */
function useNextWidth(ref: { current: HTMLElement | null }) {
  useLayoutEffect(() => {
    const side = ref.current;
    if (!side) return;
    const measure = () => side.style.setProperty('--next-w', `${widestNext(side)}px`);
    measure();
    void document.fonts?.ready.then(measure);
  });
}

/** One list of projects. In «Cómo va» each row goes on to the right and tells; anywhere else only the logo and the name stay, in the same place. */
export function Side() {
  const home = where() === 'home';
  const searching = home && !!S.q.trim();
  const work = S.spaces.filter((space) => !space.outside_work);
  const spaces = work.map((space) => ({ space, list: projectsIn(space.id).filter((p) => !searching || hitProject(p)) })).filter((x) => !searching || x.list.length);
  const paused = S.projects.filter((p) => p.project.status === 'paused');
  const { open, started, late, soon } = leadOf();
  const [first, rest] = open ? [s.home.started(started), s.home.due(late, soon, open - started, started)] : [s.home.empty, s.home.emptyHelp];
  const born = S.naming?.born ? S.naming.id : null;
  const ref = useRef<HTMLElement>(null);
  useNextWidth(ref);
  return (
    <nav id="side" ref={ref} aria-label={s.home.projects} hidden={where() === 'blank'}>
      <div className="s-top">
        <h2 id="lead">
          <Swap text={`${first} ${rest}`}>
            <b>{first}</b> <i>{rest}</i>
          </Swap>
        </h2>
        <button type="button" className="s-all" data-pick="" aria-current={!S.pick.length && where() !== 'life'}>
          <Icon name="list" />
          {s.home.all}
        </button>
      </div>
      <div className="row head" aria-hidden="true" hidden={!spaces.length || where() === 'life'}>
        <span />
        <span>{s.home.next}</span>
        <span>{s.home.launch}</span>
        <span>{s.home.last}</span>
      </div>
      {spaces.map(({ space, list }) => (
        <Folder key={space.id} space={space} list={list} searching={searching} />
      ))}
      {born && <Folder key={born} space={{ id: born, name: s.list.newFolder, agents_can_read: true }} list={[]} searching={false} />}
      {paused.length > 0 && !S.q && (
        <p className="paused">
          <span>{s.home.paused}</span>
          {paused.map((p) => (
            <span key={p.project.id}>
              <Logo project={p.project} size={16} />
              {p.project.name}
            </span>
          ))}
        </p>
      )}
      {!spaces.length && <p className="none">{s.home.nothing(S.q)}</p>}
      {!searching && S.mode === 'ready' && <Foot />}
      {/* Vida is not a folder: the last block of «Cómo va», and anywhere else a fixed row under «Proyecto nuevo». */}
      <LifeSection />
    </nav>
  );
}

/** The filter is said once more next to the views, with its way out. */
export function Picked() {
  const space = pickedSpace();
  const few = S.pick.slice(0, 3).flatMap((id) => S.projects.find((p) => p.project.id === id) ?? []);
  return (
    <div id="picked">
      {S.filter && where() === 'board' && (
        <span className="cx-fpill">
          <Icon name={FILTER_IC[S.filter.id]} />
          <span>{S.filter.name}</span>
          <button type="button" aria-label={s.center.unfilter(S.filter.name)} title={s.center.unfilterTip(escKey())} onClick={unfilter}>
            <Icon name="x" />
          </button>
        </span>
      )}
      {where() === 'life' && (
        <button type="button" className="pk" aria-label={s.life.leave} onClick={closeLife}>
          {s.life.only}
          <Icon name="x" />
        </button>
      )}
      {where() !== 'blank' && where() !== 'life' && S.pick.length > 0 && (
        <>
          {space ? (
            <button type="button" className="pk" data-pick="" aria-label={s.home.remove(space.name)}>
              {s.picked.only(space.name)}
              <Icon name="x" />
            </button>
          ) : (
            few.map(({ project }) => (
              <button key={project.id} type="button" className="pk" data-add={project.id} aria-label={s.home.remove(project.name)} title={s.picked.remove}>
                <Logo project={project} size={16} />
                <span>{project.name}</span>
                <Icon name="x" />
              </button>
            ))
          )}
          {!space && S.pick.length > 3 && <span>{s.picked.more(S.pick.length - 3)}</span>}
          {S.pick.length > 1 && (
            <button type="button" className="all" data-pick="">
              {s.picked.all}
            </button>
          )}
        </>
      )}
    </div>
  );
}
