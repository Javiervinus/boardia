import { PROJECT_KEY, projectKeyFor, type Project, type ProjectIcon } from '@task-board/core';
import { EASE, MS } from '@task-board/tokens';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { closing, pick } from '../actions.ts';
import { commit, rowEl } from '../commit.ts';
import { viewOf, where } from '../derive.ts';
import { Icon } from '../icons.tsx';
import { changeProject, cleanName, makeProject, NO_ICON, type Made } from '../list.ts';
import { closePopup, lastInputWasKeyboard, showPanel, type Place } from '../menu.ts';
import { reduced } from '../motion.ts';
import { S, savePrefs, update, without, type Draft } from '../store.ts';
import { s } from '../strings/index.ts';
import { api, denied, details, failed } from '../sync.ts';
import { norm } from '../words.ts';
import { EMOJI } from './Panels.tsx';
import { Logo } from './Pieces.tsx';

const NAME = 60;
const CODE = 10;

/** Where a new project goes when nothing says it: a folder the agents can see. */
const startIn = (): string => {
  const p = S.pick.length === 1 ? viewOf(S.pick[0])?.project : undefined;
  return p?.origin === 'local' ? p.space_id : (S.spaces.find((x) => x.agents_can_read) ?? S.spaces[0])!.id;
};

/** One form to make a project and to change it. The same one opens inside the list of projects. `live` hears every letter. */
export function ProjectForm({ project, name: text = '', space: first, live, done }: { project?: Project; name?: string; space?: string; live?: (draft: Draft) => void; done: (made: Made) => void }) {
  const [name, setName] = useState(project?.name ?? text);
  const [space, setSpace] = useState(project?.space_id ?? first ?? startIn);
  const [icon, setIcon] = useState<ProjectIcon>(project?.icon ?? NO_ICON);
  /** Empty while the code follows the name. */
  const [own, setOwn] = useState(project?.key ?? '');
  const [face, setFace] = useState(false);
  const upload = useRef<{ file: File; space: string } | null>(null);
  const [nameBox, codeBox, file, box] = [useRef<HTMLInputElement>(null), useRef<HTMLInputElement>(null), useRef<HTMLInputElement>(null), useRef<HTMLDivElement>(null)];
  const help = useId();
  const { data: keys } = useQuery({ queryKey: ['keys'], queryFn: () => api().projectKeys() }, details);
  const { data: detail } = useQuery({ queryKey: ['project', project?.id], queryFn: () => api().project(project!.id), enabled: !!project }, details);
  const taken = (key: string) => keys?.find((x) => x.key === key && x.project_id !== project?.id) ?? S.projects.find((p) => p.project.key === key && p.project.id !== project?.id)?.project;
  const clean = cleanName(name);
  const key = own || (clean ? projectKeyFor(clean, (x) => !!taken(x)) : '');
  const other = taken(key);
  const bad = !key ? '' : !PROJECT_KEY.test(key) ? s.form.codeHelp : other ? s.form.codeTaken(other.name) : '';

  useLayoutEffect(() => {
    const input = nameBox.current!;
    input.focus({ preventScroll: true });
    if (project) input.select();
    else input.setSelectionRange(NAME, NAME);
  }, []);
  const said = useRef(live);
  said.current = live;
  useEffect(() => said.current?.({ name: clean, space, icon }), [clean, space, icon]);
  useLayoutEffect(() => {
    if (face && !reduced() && !lastInputWasKeyboard()) box.current!.animate([{ height: 0, opacity: 0 }, { height: `${box.current!.offsetHeight}px`, opacity: 1 }], { duration: MS.mid, easing: EASE.out });
  }, [face]);

  const wear = (next: ProjectIcon) => {
    setIcon(next);
    setFace(false);
    nameBox.current!.focus({ preventScroll: true });
  };
  const bring = async (image: File, into: string) => {
    const { id } = await api().upload(image, { space: into, name: image.name, use: 'logo' });
    upload.current = { file: image, space: into };
    return { source: 'chosen', attachment_id: id, emoji: null } as const;
  };
  const found = detail?.icon_options ?? [];
  return (
    <form
      className="nf"
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!clean) return nameBox.current!.focus();
        if (bad) return codeBox.current!.focus();
        // A file belongs to one folder: he may have changed it after choosing the picture.
        const image = upload.current;
        const made = { name: clean, space, key, icon };
        if (image && icon.attachment_id && image.space !== space) bring(image.file, space).then((next) => done({ ...made, icon: next }), failed);
        else done(made);
      }}
    >
      <div className="nf-top">
        <button type="button" className="nf-logo" aria-expanded={face} aria-label={s.form.logo} title={s.form.logo} onClick={() => setFace(!face)}>
          {clean || icon.emoji || icon.attachment_id ? (
            <Logo project={{ id: project?.id ?? '', name: clean, icon, is_inbox: project?.is_inbox ?? false }} size={44} />
          ) : (
            <span className="logo blank">
              <Icon name="image" />
            </span>
          )}
        </button>
        <input ref={nameBox} name="name" placeholder={s.form.name} aria-label={s.form.nameLabel} maxLength={NAME} spellCheck={false} value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      {face && (
        <div className="nf-face" ref={box}>
          {found.length > 0 && (
            <div className="im">
              {found.map((x) => (
                <button key={x.id} type="button" aria-label={s.icon.use} aria-pressed={icon.attachment_id === x.id} onClick={() => wear(project!.icon.attachment_id === x.id ? project!.icon : { source: 'chosen', attachment_id: x.id, emoji: null })}>
                  <Logo project={{ id: '', name: clean, icon: { source: 'found', attachment_id: x.id, emoji: null } }} size={40} />
                </button>
              ))}
            </div>
          )}
          <div className="g7">
            {EMOJI.slice(0, 13).map((x) => (
              <button key={x} type="button" aria-pressed={icon.emoji === x} onClick={() => wear(icon.emoji === x ? { source: 'none', attachment_id: null, emoji: null } : { source: 'emoji', attachment_id: null, emoji: x })}>
                {x}
              </button>
            ))}
            <button type="button" aria-label={s.icon.upload} title={s.icon.upload} onClick={() => file.current!.click()}>
              <Icon name="image" />
            </button>
          </div>
          <input
            ref={file}
            hidden
            type="file"
            accept="image/*"
            onChange={(e) => {
              const image = e.target.files?.[0];
              if (image) bring(image, space).then(wear, failed);
            }}
          />
        </div>
      )}
      <div
        className="nf-in"
        role="radiogroup"
        aria-label={s.form.folder}
        onKeyDown={(e) => {
          const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
          if (!step) return;
          e.preventDefault();
          const at = (S.spaces.findIndex((x) => x.id === space) + step + S.spaces.length) % S.spaces.length;
          setSpace(S.spaces[at]!.id);
          (e.currentTarget.children[at] as HTMLElement).focus();
        }}
      >
        {S.spaces.map((x) => (
          <button
            key={x.id}
            type="button"
            role="radio"
            aria-checked={x.id === space}
            tabIndex={x.id === space ? 0 : -1}
            onClick={() => {
              setSpace(x.id);
              if (!lastInputWasKeyboard()) nameBox.current!.focus({ preventScroll: true });
            }}
          >
            <Icon name="folder" />
            <span>{x.name}</span>
          </button>
        ))}
      </div>
      <div className="nf-end">
        <label>
          {s.form.code}
          <input ref={codeBox} name="code" aria-label={s.form.codeLabel} aria-describedby={help} aria-invalid={!!bad} maxLength={CODE} spellCheck={false} autoCapitalize="characters" value={key} onChange={(e) => setOwn(norm(e.target.value).toUpperCase().replace(/[^A-Z0-9]/g, ''))} />
        </label>
        <small id={help} className={bad ? 'late' : project && key !== project.key ? undefined : 'num'} role="status">
          {bad || (key && (project && key !== project.key ? s.form.codeOld(project.key) : `${key}-1`))}
        </small>
        <button type="submit" className="btn ink">
          {project ? s.form.save : s.form.create}
        </button>
      </div>
    </form>
  );
}

/** A new project is born in the list: its row is there while he writes the name, and changes folder with it. */
export function newProject(into?: string): void {
  if (S.mode !== 'ready' || !S.projects.length || denied()) return;
  closing.now();
  closePopup();
  const space = into ?? startIn();
  const home = where() === 'home';
  const open = (id: string) => {
    commit(() => (S.fold = without(S.fold, id)));
    savePrefs();
  };
  commit(() => Object.assign(S, { ask: null, q: home ? '' : S.q, draft: { name: '', space, icon: NO_ICON } }));
  open(space);
  const row = document.querySelector<HTMLElement>('#side .row.draft');
  row?.scrollIntoView({ block: 'nearest' });
  const at = (row?.querySelector('.r-id') ?? document.getElementById('add')!).getBoundingClientRect();
  showPanel(
    at,
    s.list.newProject,
    (close) => (
      <div className="box nfp">
        <ProjectForm
          space={space}
          live={(draft) => {
            if (!S.draft) return;
            if (draft.space === S.draft.space) return update(() => (S.draft = draft));
            commit(() => {
              S.draft = draft;
              S.fold = without(S.fold, draft.space);
            });
            document.querySelector('#side .row.draft')?.scrollIntoView({ block: 'nearest' });
          }}
          done={(made) => {
            const id = makeProject(made, { ask: home });
            close();
            if (home) rowEl(id)?.scrollIntoView({ block: 'nearest' });
            else pick([id], 'home');
          }}
        />
      </div>
    ),
    { side: !!row, closed: () => S.draft && commit(() => (S.draft = null)), next: () => document.querySelector<HTMLElement>('#side .r-ask') },
  );
}

export const editProject = (id: string, at: Place): void =>
  void (
    denied() ||
    showPanel(at, s.form.edit(viewOf(id)!.project.name), (close) => (
      <div className="box nfp">
        <ProjectForm
          project={viewOf(id)!.project}
          done={(made) => {
            close();
            changeProject(id, made);
          }}
        />
      </div>
    ))
  );
