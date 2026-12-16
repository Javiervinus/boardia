import { openCenter } from '../center.ts';
import { LIMITS, type Attachment, type Label, type Project, type Task } from '@task-board/core';
import { useQuery } from '@tanstack/react-query';
import { EASE, MS } from '@task-board/tokens';
import { useLayoutEffect, useRef, useState } from 'react';
import { addTo, archive, ask, block, copyFull, enter, openInJira, opening, pickState, resume, setIcon, setLabels, setLaunch, toTask, unblock } from '../actions.ts';
import { columns, external, inboxOf, opened, taskOf, tasksOf, viewOf } from '../derive.ts';
import { Icon, type IconName } from '../icons.tsx';
import { lastUsed, remember, takes } from '../list.ts';
import { lastInputWasKeyboard, showMenu, showPanel, type Place } from '../menu.ts';
import { reduced } from '../motion.ts';
import { platform, type MenuItems } from '../platform/index.ts';
import { S, update, useBoard } from '../store.ts';
import { s } from '../strings/index.ts';
import { api, details, failed, send, wait } from '../sync.ts';
import { norm } from '../words.ts';
import { movePanel } from './ListMenus.tsx';
import { openTaskPast } from './Past.tsx';
import { LabelIcon, Logo, Picture, stateIcon } from './Pieces.tsx';
import { ProjectList } from './Projects.tsx';

/** Everything a task can do, the same list everywhere. */
export function taskItems(id: string, at: () => Place): MenuItems {
  const t = taskOf(id)!;
  if (external(t)) return [{ name: s.jira.open, run: () => openInJira(id) }];
  const copies: MenuItems = [{ name: s.menu.copy, run: () => void resume(id) }, { name: s.menu.copyFull, run: () => void copyFull(id) }];
  // Without the server, only what reads.
  if (S.offline) return copies;
  return [
    ...copies,
    null,
    { name: s.menu.moveTo, items: stateItems(t) },
    null,
    ...(t.parent ? [] : [{ name: s.sort.other, run: () => movePanel([id], at()) }]),
    t.block ? { name: s.menu.unblock, run: () => unblock(id) } : { name: s.menu.block, run: () => blockPanel(at(), id) },
    { name: t.for_launch ? s.menu.noLaunch : s.menu.launch, run: () => setLaunch(id, !t.for_launch) },
    ...(t.parent ? [{ name: s.task.toTask, run: () => toTask(id) }] : []),
    null,
    { name: s.past.see, run: () => void openTaskPast(id) },
    null,
    ...(t.category === 'canceled' ? [] : [{ name: s.menu.cancel, run: () => pickState(id, 'canceled') }]),
    { name: s.menu.archive, run: () => archive(id) },
  ];
}
export const stateItems = (t: Task) => columns().map((x) => ({ name: x.name, on: t.status_id === x.id, run: () => pickState(t.id, x.category) }));
export const cardMenu = (id: string, at: Place): void => showMenu(at, [{ name: s.app.open, run: () => opening.card(id) }, ...taskItems(id, () => at)]);

const LABEL_ICONS: IconName[] = ['dot', 'user', 'pen', 'bug', 'bulb', 'flag', 'bolt', 'star', 'heart', 'globe', 'phone', 'code', 'cart', 'book'];
const LABEL_COLORS = Object.entries(s.labels.colors);

function Labels({ id }: { id: string }) {
  useBoard();
  const [q, setQ] = useState('');
  const [editing, edit] = useState<string | null>(null);
  const t = taskOf(id);
  if (!t) return null;
  const names = t.labels.map((l) => l.name);
  const toggle = (name: string) => {
    setLabels(id, names.includes(name) ? names.filter((x) => x !== name) : [...names, name]);
    setQ('');
  };
  const create = async (name: string) => {
    try {
      const label = await send('createLabel', { name, icon: 'dot', color: 'ink' });
      update(() => (S.labels = [...S.labels.filter((l) => l.id !== label.id), label]));
      toggle(label.name);
      edit(label.id);
    } catch (error) {
      failed(error);
    }
  };
  const change = (label: Label, body: Partial<Pick<Label, 'icon' | 'color'>>) => {
    const next = { ...label, ...body };
    update(() => {
      S.labels = S.labels.map((l) => (l.id === label.id ? next : l));
      S.tasks = new Map([...S.tasks].map(([k, x]) => [k, x.labels.some((l) => l.id === label.id) ? { ...x, labels: x.labels.map((l) => (l.id === label.id ? next : l)) } : x]));
    });
    send('patchLabel', label.id, body).catch(failed);
  };
  const now = S.labels.find((l) => l.id === editing);
  if (now)
    return (
      <div className="box lbs">
        <header>
          <LabelIcon label={now} />
          <b>{now.name}</b>
          <button type="button" className="btn" autoFocus onClick={() => edit(null)}>
            {s.app.done}
          </button>
        </header>
        <div className="g7" role="group" aria-label={s.labels.icon}>
          {LABEL_ICONS.map((i) => (
            <button key={i} type="button" data-i={i} aria-label={i} aria-pressed={(now.icon ?? 'dot') === i} onClick={() => change(now, { icon: i })}>
              <LabelIcon label={{ icon: i, color: now.color }} />
            </button>
          ))}
        </div>
        <div className="g7" role="group" aria-label={s.labels.color}>
          {LABEL_COLORS.map(([c, name]) => (
            <button key={c} type="button" data-c={c} aria-label={name} title={name} aria-pressed={(now.color ?? 'ink') === c} onClick={() => change(now, { color: c })}>
              <LabelIcon label={{ icon: 'dot', color: c }} />
            </button>
          ))}
        </div>
      </div>
    );
  const text = q.trim().toLowerCase();
  const list = S.labels.filter((l) => norm(l.name).includes(norm(text)));
  return (
    <div className="box lbs">
      <input
        autoFocus
        autoComplete="off"
        placeholder={s.labels.find}
        aria-label={s.labels.find}
        value={q}
        maxLength={40}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
          e.preventDefault();
          if (list[0]) toggle(list[0].name);
          else if (text) void create(text);
        }}
      />
      <div>
        {list.map((l) => (
          <span key={l.id}>
            <button type="button" aria-pressed={names.includes(l.name)} onClick={() => toggle(l.name)}>
              <LabelIcon label={l} />
              {l.name}
              {names.includes(l.name) && <Icon name="check" className="on" />}
            </button>
            <button type="button" data-e={l.id} aria-label={s.labels.change(l.name)} title={s.labels.changeTitle} onClick={() => edit(l.id)}>
              <Icon name="pen" />
            </button>
          </span>
        ))}
        {text && !S.labels.some((l) => norm(l.name) === norm(text)) && (
          <span>
            <button type="button" onClick={() => void create(text)}>
              <Icon name="plus" />
              {s.labels.create(text)}
            </button>
          </span>
        )}
      </div>
    </div>
  );
}
export const labelPanel = (at: Place, id: string): void => showPanel(at, s.task.labels, () => <Labels id={id} />);

/** Whatever already waits for this task cannot be what stops it. */
const waitsFor = (x: Task, id: string) => {
  const passed = new Set<string>();
  for (let y: Task | undefined = x; y && !passed.has(y.id); y = taskOf(y.block?.by?.id)) {
    if (y.id === id) return true;
    passed.add(y.id);
  }
  return false;
};
export function blockPanel(at: Place, id: string): void {
  const t = taskOf(id)!;
  const list = tasksOf(t.project_id)
    .filter((x) => opened(x) && !external(x) && x.parent?.id !== id && x.id !== t.parent?.id && !waitsFor(x, id))
    .slice(0, 6);
  showPanel(at, s.block.label, (close) => (
    <div className="box blk-m">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const input = e.currentTarget.elements.namedItem('why') as HTMLInputElement;
          const reason = input.value.trim().replace(/\.$/, '');
          if (!reason) return input.focus();
          close();
          block(id, { reason });
        }}
      >
        <input name="why" autoFocus autoComplete="off" placeholder={s.block.label} aria-label={s.block.label} maxLength={LIMITS.blockReason} />
        <button type="submit" className="btn ink">
          {s.app.done}
        </button>
      </form>
      {list.length > 0 && (
        <>
          <p>{s.block.or}</p>
          <div>
            {list.map((x) => (
              <button
                key={x.id}
                type="button"
                onClick={() => {
                  close();
                  block(id, { by: x });
                }}
              >
                <Icon name={stateIcon(x)} />
                {x.title}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  ));
}

ask.open = (id, left, answer) => {
  let how: 'done' | 'cancel' | null = null;
  const show = () => {
    const card = document.querySelector(S.open === id ? '#detail .d-state' : `#board .card[data-id="${id}"], #ink-list > li[data-id="${id}"], .v-row[data-vid="${id}"]`);
    showPanel(
      (card ?? document.getElementById('add')!).getBoundingClientRect(),
      s.ask.label,
      (close) => {
        const pick = (x: 'done' | 'cancel') => () => {
          how = x;
          close();
        };
        return (
          <div className="box ask">
            <b>{s.ask.title(left.length)}</b>
            <ul>
              {left.slice(0, 5).map((x) => (
                <li key={x.id}>
                  <Icon name={stateIcon(x)} />
                  {x.title}
                </li>
              ))}
            </ul>
            <div>
              <button type="button" className="btn" onClick={pick('cancel')}>
                {s.ask.cancel(left.length)}
              </button>
              <button type="button" className="btn ink" autoFocus onClick={pick('done')}>
                {s.ask.done(left.length)}
              </button>
            </div>
          </div>
        );
      },
      { closed: () => answer(how) },
    );
  };
  // The pointer is still letting go of the card.
  if (lastInputWasKeyboard()) show();
  else void wait(60).then(show);
};

export const EMOJI = [...'🚗🎮🤖📚💸📊🎨🌱🔧⭐🧪🛒🏠🎧📷🧭💬🎯'];
const firstEmoji = (text: string) => [...new Intl.Segmenter('es', { granularity: 'grapheme' }).segment(text)].map((x) => x.segment).find((x) => /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(x));

function Icons({ id, close }: { id: string; close: () => void }) {
  useBoard();
  const file = useRef<HTMLInputElement>(null);
  const { data } = useQuery({ queryKey: ['project', id], queryFn: () => api().project(id) }, details);
  const { project } = viewOf(id)!;
  const found = data?.icon_options ?? [];
  // With one logo in the folder there is an automatic one. With several, nobody but him can tell which.
  const auto = found.length === 1;
  const own = project.icon.source === 'chosen' || project.icon.source === 'emoji' || (auto && project.icon.source === 'none');
  const set = (body: Parameters<typeof setIcon>[1], said?: string) => {
    close();
    setIcon(id, body, said);
  };
  return (
    <div className="box ico">
      <p>{found.length ? s.icon.found : s.icon.none}</p>
      {found.length > 0 && (
        <div className="im">
          {found.map((x) => (
            <button key={x.id} type="button" aria-label={s.icon.use} aria-pressed={project.icon.attachment_id === x.id} onClick={() => set({ attachment_id: x.id })}>
              <Logo project={{ ...project, icon: { source: 'found', attachment_id: x.id, emoji: null } }} size={44} />
            </button>
          ))}
        </div>
      )}
      <button type="button" className="up" onClick={() => file.current!.click()}>
        <Icon name="image" />
        {s.icon.upload}
      </button>
      <input
        ref={file}
        hidden
        type="file"
        accept="image/*"
        onChange={(e) => {
          const image = e.target.files?.[0];
          if (image) api().upload(image, { space: project.space_id, name: image.name, use: 'logo' }).then((x) => set({ attachment_id: x.id }), failed);
        }}
      />
      <p>{s.icon.emoji}</p>
      <div className="g7">
        {EMOJI.map((x) => (
          <button key={x} type="button" aria-pressed={project.icon.emoji === x} onClick={() => set({ emoji: x })}>
            {x}
          </button>
        ))}
        <input
          placeholder={s.icon.other}
          aria-label={s.icon.otherLabel}
          autoComplete="off"
          onChange={(e) => {
            const emoji = firstEmoji(e.target.value);
            if (emoji) set({ emoji });
          }}
        />
      </div>
      {own && (
        <button type="button" className="back" onClick={() => (auto ? set({}, s.toast.iconAuto) : set(found.length ? { initials: true } : {}, s.icon.noLogo))}>
          {auto ? s.icon.auto : s.icon.initials}
        </button>
      )}
    </div>
  );
}

/** Several logos in the folder and none chosen: the best one shows meanwhile, and he can pick another. */
export const logosToPick = (project: Project, found: Attachment[] | undefined): Attachment[] => (project.icon.source === 'found' && found && found.length > 1 ? found : []);

function Logos({ id, found, close }: { id: string; found: Attachment[]; close: () => void }) {
  const file = useRef<HTMLInputElement>(null);
  const [seen, see] = useState<string | null>(found[0]!.id);
  const { project } = viewOf(id)!;
  const shown = { ...project, icon: { source: seen ? 'found' : 'initials', attachment_id: seen, emoji: null } } as const;
  const look = (what: string | null) => ({ onPointerEnter: () => see(what), onFocus: () => see(what) });
  /** The chosen one travels from here to its place. */
  const set = (attachment_id: string, el?: HTMLElement) => {
    const from = el && !lastInputWasKeyboard() && !reduced() ? el.getBoundingClientRect() : undefined;
    close();
    setIcon(id, { attachment_id }, s.icon.picked);
    enter.logo(from);
  };
  return (
    <div className="box r3-logo">
      <div className="r3-cands" role="group" aria-label={s.icon.options}>
        {found.map((x, i) => (
          <button key={x.id} type="button" autoFocus={!i} aria-label={s.icon.option(i + 1, found.length)} {...look(x.id)} onClick={(e) => set(x.id, e.currentTarget)}>
            <Picture id={x.id} fallback="" />
          </button>
        ))}
      </div>
      <div className="r3-try" aria-hidden="true">
        {['light', 'dark'].map((theme) => (
          <p key={theme} className={`see-${theme}`}>
            <Logo project={shown} size={24} />
            <b>{project.name}</b>
          </p>
        ))}
      </div>
      <button
        type="button"
        {...look(null)}
        onClick={() => {
          close();
          setIcon(id, { initials: true }, s.icon.noLogo);
        }}
      >
        {s.icon.useInitials}
      </button>
      <button type="button" {...look(found[0]!.id)} onClick={() => file.current!.click()}>
        <Icon name="image" />
        {s.icon.uploadOther}
      </button>
      <input
        ref={file}
        hidden
        type="file"
        accept="image/*"
        onChange={(e) => {
          const image = e.target.files?.[0];
          if (image) api().upload(image, { space: project.space_id, name: image.name, use: 'logo' }).then((x) => set(x.id), failed);
        }}
      />
    </div>
  );
}
export const logoPanel = (at: Place, id: string, found: Attachment[]): void => showPanel(at, s.icon.pick, (close) => <Logos id={id} found={found} close={close} />);
export const iconPanel = (at: Place, id: string): void => showPanel(at, s.icon.changeTitle, (close) => <Icons id={id} close={close} />);

/** A new task in one project: the panel of the middle, in Crear. */
export function quickAdd(project?: string): void {
  openCenter('make', { project, src: null });
}
