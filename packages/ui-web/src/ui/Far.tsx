import type { HomeInfo } from '@task-board/core';
import { EASE } from '@task-board/tokens';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Icon } from '../icons.tsx';
import { reduced } from '../motion.ts';
import { platform } from '../platform/index.ts';
import { arrivals, type Comer } from '../reach.ts';
import { s } from '../strings/index.ts';
import { api } from '../sync.ts';
import { Two } from './MoveState.tsx';
import { Pair } from './Settings.tsx';
import { live, tell, useMe } from './SettingsParts.tsx';

/** While the pane is open, who arrived is asked for this often. */
const LOOK_EVERY = 5_000;
const ARRIVE_MS = 460;

const windows = (c: Comer): boolean => /windows/i.test(c.name);
/** «tu iPhone», «tus agentes»: how a device reads in a sentence. Two of the same kind go by their names. */
const short = (c: Comer, all: Comer[]): string =>
  c.kind === 'agent' ? s.far.agents(c.n) : all.filter((x) => x.kind === c.kind).length > 1 || (c.kind === 'pc' && !windows(c)) ? c.name : s.far.one[c.kind];
const plural = (list: Comer[]): boolean => list.length > 1 || (list[0]?.kind === 'agent' && list[0].n > 1);

/** The devices that stand under one computer of the drawing. */
const Stand = ({ list, side }: { list: Comer[]; side: 0 | 1 }) =>
  list.map((c) => (
    <em key={c.id} data-w={c.id} data-side={side}>
      <Icon name={c.kind} />
      {c.kind === 'agent' && c.n > 1 && <u>{c.n}</u>}
    </em>
  ));

/**
 * Who already arrived at this home since it opened, each one under the computer it uses. The one still looking at the
 * old computer has «Traerlo»: the iPhone with the code, another computer with a link, the agents with a copied request.
 * When one arrives, it crosses from one computer to the other.
 */
export function Far({ home, me }: { home: HomeInfo; me: string }) {
  const who = useMe();
  const tokens = useQuery({ queryKey: ['tokens'], queryFn: () => api().tokens(), ...live, refetchInterval: LOOK_EVERY });
  useQuery({ queryKey: ['home'], queryFn: () => api().home(), refetchInterval: LOOK_EVERY });
  const [one, setOne] = useState<Comer | null>(null);
  const box = useRef<HTMLDivElement>(null);
  /** Where each device stood the last time, to make it cross when it changes computer. */
  const stood = useRef(new Map<string, { side: string; rect: DOMRect }>());
  const was = useRef<Comer[] | null>(null);

  const data = tokens.data && who.data ? arrivals(tokens.data, who.data.token_id, home) : null;
  const missingIds = data?.missing.map((c) => `${c.id}:${c.n}`).join() ?? '';

  // One that was missing is not anymore: it says so, and its own screen goes back to the list.
  useEffect(() => {
    if (!data) return;
    const before = was.current;
    was.current = data.missing;
    if (!before) return;
    const left = (c: Comer) => data.missing.find((x) => x.id === c.id)?.n ?? 0;
    const gone = before.filter((c) => left(c) < c.n);
    for (const c of gone) {
      const k = c.n - left(c);
      tell(s.far.came(k === c.n ? short(c, before) : s.tray.agents(k), k > 1));
    }
    if (one && gone.some((c) => c.id === one.id && !left(c))) setOne(null);
  }, [missingIds]);

  useLayoutEffect(() => {
    const next = new Map<string, { side: string; rect: DOMRect }>();
    box.current?.querySelectorAll<HTMLElement>('[data-w]').forEach((el) => {
      const rect = el.getBoundingClientRect();
      const before = stood.current.get(el.dataset.w!);
      if (before && before.side !== el.dataset.side && !reduced())
        el.animate([{ transform: `translate(${before.rect.left - rect.left}px, ${before.rect.top - rect.top}px)` }, { transform: 'none' }], { duration: ARRIVE_MS, easing: EASE.move });
      next.set(el.dataset.w!, { side: el.dataset.side!, rect });
    });
    stood.current = next;
  });

  if (!data || !who.data) return null;
  const old = home.peer?.name ?? s.move.other;
  const url = home.url ?? '';
  const { came, missing } = data;

  if (one?.kind === 'phone')
    return <Pair url={url} cancel={() => setOne(null)} say={{ title: s.far.phone, help: s.far.phoneHelp, cancel: s.far.back }} />;
  if (one) {
    // Readable, as he may type it: the address without «https://», which the app puts back.
    const link = `tablero://move?u=${encodeURI(url.replace(/^https:\/\//, ''))}&i=${encodeURIComponent(who.data.instance_id)}`;
    return (
      <div>
        <div className="s3-hero">
          <h2>{s.far.open(short(one, missing))}</h2>
          <p>{s.far.openHelp}</p>
        </div>
        <p className="r6-cmd">
          <code translate="no">{link}</code>
          <button type="button" className="btn ink" autoFocus onClick={() => void platform.copyText(link).then(() => tell(s.far.copied(windows(one))))}>
            {s.far.copy}
          </button>
        </p>
        <div className="s3-acts">
          <button type="button" className="btn" onClick={() => setOne(null)}>
            {s.far.back}
          </button>
        </div>
      </div>
    );
  }

  const names = (list: Comer[]) => list.map((c) => short(c, list));
  return (
    <div ref={box}>
      <div className="s3-hero">
        <h2>{missing.length ? s.far.missing(names(missing), plural(missing)) : s.far.all}</h2>
        <p>{missing.length ? s.far.missingHelp(me) : s.far.allHelp(me)}</p>
      </div>
      <Two
        names={[old, home.name]}
        at={1}
        notes={[missing.length ? s.far.quiet : s.far.nobody, s.reach.lives]}
        who={[<Stand key="old" list={missing} side={0} />, <Stand key="new" list={came} side={1} />]}
        say={s.far.say(names(came), plural(came), names(missing), plural(missing))}
      />
      {missing.length > 0 && (
        <ul className="s3-list">
          {missing.map((c, i) => (
            <li key={c.id}>
              <span className="s3-ic">
                <Icon name={c.kind} />
              </span>
              <div className="s3-two">
                <b>{c.kind === 'agent' ? (c.n === 1 ? c.name : s.far.agentsRow(c.n)) : c.name}</b>
                <small>{s.far.looks(old, c.kind === 'agent' && c.n > 1)}</small>
              </div>
              {c.kind === 'agent' ? (
                <button type="button" className={i ? 'btn' : 'btn ink'} onClick={() => void platform.copyText(s.far.request(url)).then(() => tell(s.far.asked))}>
                  {s.far.ask}
                </button>
              ) : (
                <button type="button" className={i ? 'btn' : 'btn ink'} onClick={() => setOne(c)}>
                  {s.far.bring}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
