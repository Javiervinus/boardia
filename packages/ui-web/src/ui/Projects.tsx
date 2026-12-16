import type { Project } from '@task-board/core';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { projectsIn, viewOf } from '../derive.ts';
import { Icon } from '../icons.tsx';
import { cleanName, makeProject } from '../list.ts';
import { S } from '../store.ts';
import { s } from '../strings/index.ts';
import { norm } from '../words.ts';
import { Logo } from './Pieces.tsx';
import { ProjectForm } from './ProjectForm.tsx';

const NEW = 'new';

interface Props {
  value?: string | undefined;
  /** Where the tasks already are. */
  avoid?: string | undefined;
  /** First of all, the last one used. */
  top?: string | undefined;
  /** `made`: it did not exist before. */
  pick: (id: string, made?: boolean) => void;
}

/**
 * One list to choose a project from, by folder and with search. What another tool fills is never here.
 * The focus stays in the search box; the arrows move the choice. A project that does not exist yet is made right here.
 */
export function ProjectList({ value, avoid, top, pick }: Props) {
  const id = useId();
  const [text, setText] = useState('');
  const [making, make] = useState(false);
  const q = norm(text.trim());
  const last = !q && top !== avoid ? viewOf(top)?.project : undefined;
  const fits = ({ project: p }: { project: Project }) => p.origin === 'local' && p.id !== avoid && p.id !== last?.id && (!q || norm(`${p.name} ${p.key}`).includes(q));
  const groups = S.spaces.map((space) => ({ id: space.id, name: space.name, list: projectsIn(space.id).filter(fits).map((x) => x.project) })).filter((x) => x.list.length);
  if (last) groups.unshift({ id: 'last', name: s.sort.last, list: [last] });
  const all = [...groups.flatMap((x) => x.list.map((p) => p.id)), NEW];
  const [chosen, choose] = useState(value);
  const at = chosen && all.includes(chosen) ? chosen : all[0]!;
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const show = () => list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  useLayoutEffect(() => {
    input.current!.focus({ preventScroll: true });
    show();
  }, []);
  const byKey = useRef(false);
  useLayoutEffect(() => {
    if (byKey.current) show();
    byKey.current = false;
  }, [at]);
  const take = (one: string) => (one === NEW ? make(true) : pick(one));
  const option = (one: string) => ({ type: 'button', role: 'option', tabIndex: -1, id: `${id}${one}`, 'aria-selected': one === at, onPointerMove: () => one !== at && choose(one), onClick: () => take(one) }) as const;

  if (making) return <ProjectForm name={cleanName(text)} done={(made) => pick(makeProject(made, { quiet: true }), true)} />;
  return (
    <div className="pl">
      <label className="pl-q">
        <Icon name="search" />
        <input
          ref={input}
          role="combobox"
          aria-expanded="true"
          aria-controls={id}
          aria-activedescendant={`${id}${at}`}
          aria-label={s.quick.search}
          placeholder={s.quick.search}
          autoComplete="off"
          spellCheck={false}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            choose(undefined);
            list.current!.scrollTop = 0;
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
            if (!step && e.key !== 'Enter') return;
            e.preventDefault();
            if (!step) return take(at);
            byKey.current = true;
            choose(all[(all.indexOf(at) + step + all.length) % all.length]);
          }}
        />
      </label>
      <div className="pl-list" id={id} ref={list} role="listbox" aria-label={s.home.projects} onPointerDown={(e) => e.preventDefault()}>
        {groups.map((group) => (
          <div key={group.id} role="group" aria-label={group.name}>
            <p aria-hidden="true">{group.name}</p>
            {group.list.map((p) => (
              <button key={p.id} {...option(p.id)}>
                <Logo project={p} size={20} />
                <span title={p.name}>{p.name}</span>
                {p.id === value && <Icon name="check" />}
              </button>
            ))}
          </div>
        ))}
        <div className="pl-foot" role="presentation">
          <button {...option(NEW)}>
            <span className="pl-i">
              <Icon name="plus" />
            </span>
            <span>{q && !groups.length ? s.sort.make(cleanName(text)) : s.list.newProject}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
