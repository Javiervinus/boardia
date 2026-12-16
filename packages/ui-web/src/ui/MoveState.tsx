import { ApiError, type HomeInfo } from '@task-board/core';
import { useState, type ReactNode } from 'react';
import { Icon } from '../icons.tsx';
import { S } from '../store.ts';
import { s } from '../strings/index.ts';
import { api, details, proveAgain } from '../sync.ts';
import { Logos } from './Pieces.tsx';
import { here, Row, tell, wrong } from './SettingsParts.tsx';

/**
 * Where the board lives: only one computer is full, or none while it moves (`at` null). `doc`: how full the file is.
 * `notes`: a line under each name. `who`: the devices under the computer they use, and `say`, the words for them.
 */
export function Two({ names, at = 0, notes, doc, who, say }: { names: [string, string]; at?: 0 | 1 | null; notes?: [string, string]; doc?: number; who?: [ReactNode, ReactNode]; say?: string }) {
  const side = (i: 0 | 1) => (
    <figure className={i === at ? 'full' : undefined}>
      {at === null ? <Logos from={i ? 0 : 7} to={i ? 7 : 15} /> : i === at ? <Logos /> : <div />}
      <i />
      <figcaption>
        <b>{names[i]}</b>
        {notes?.[i] && <small>{notes[i]}</small>}
      </figcaption>
      {who && <span className="r6-who">{who[i]}</span>}
    </figure>
  );
  return (
    <div className="r5-two" role="img" aria-label={say || (at === null ? s.move.movingSay(names[0], names[1]) : s.move.lives(names[at]))}>
      {side(0)}
      <div className="r5-way">
        {doc === undefined ? (
          <Icon name="away" />
        ) : (
          <span className="r5-doc">
            <u style={{ transform: `scaleY(${doc})` }} />
          </span>
        )}
      </div>
      {side(1)}
    </div>
  );
}

const again = () => void details.invalidateQueries({ queryKey: ['home'] });

/** Nobody writes for a moment, and everybody reads. The logos are halfway across. */
function Moving({ home, machine }: { home: HomeInfo; machine: string }) {
  const to = home.moved_to!.name;
  return (
    <>
      <div className="s3-hero">
        <h2>{s.move.moving(to)}</h2>
        <p>{s.move.movingHelp}</p>
      </div>
      <Two names={[machine, to]} at={null} />
    </>
  );
}

/** The main action of a pane that just came takes the keyboard, once. */
const grab = (el: HTMLElement | null): void => el?.focus({ preventScroll: true });

const silent = (error: unknown): boolean => error instanceof ApiError && error.code === 'home_unreachable';

/** Going back, and the new one does not answer: what stays in each one, before doing it. */
function Silent({ machine, to, tried, busy, retry, anyway }: { machine: string; to: string; tried: boolean; busy: boolean; retry: () => void; anyway: () => void }) {
  return (
    <>
      <div className="s3-hero">
        <h2>{s.move.silent(to)}</h2>
        <p>{s.move.silentHelp(machine, to)}</p>
      </div>
      <Two names={[machine, to]} at={1} notes={[s.move.untilMove, s.move.newest]} />
      <div className="s3-acts r5-mid r5-pair">
        <button type="button" className="btn ink" disabled={busy} onClick={retry} ref={grab}>
          {busy ? s.move.looking : s.move.tryAgain}
        </button>
        <button type="button" className="btn" disabled={busy} onClick={anyway}>
          {s.move.useAnyway(machine)}
        </button>
      </div>
      <p className="s3-note" role="status">
        {tried ? s.move.stillSilent(to) : s.move.silentNext(machine, to)}
      </p>
    </>
  );
}

/** The old home, after the move. It follows by itself; this is where to go back if the move went wrong. */
function Gone({ home, machine }: { home: HomeInfo; machine: string }) {
  const [busy, setBusy] = useState(false);
  // The new one did not answer the way back: once, or again after «Intentar otra vez».
  const [quiet, setQuiet] = useState<null | 'once' | 'again'>(null);
  const to = home.moved_to!.name;
  const kind = !home.moved_to!.url ? 'there' : S.proof ? 'bad' : 'moved';
  const back = async () => {
    setBusy(true);
    try {
      await api().takeOver({ wait: true });
      tell(s.move.backHere(machine));
      again();
    } catch (error) {
      if (silent(error)) setQuiet(quiet ? 'again' : 'once');
      else wrong(error);
    }
    setBusy(false);
  };
  const anyway = async () => {
    setBusy(true);
    try {
      await api().takeOver({ alone: true });
      tell(s.move.backHere(machine));
      again();
    } catch (error) {
      wrong(error);
    }
    setBusy(false);
  };
  if (quiet) return <Silent machine={machine} to={to} tried={quiet === 'again'} busy={busy} retry={() => void back()} anyway={() => void anyway()} />;
  return (
    <>
      <div className="s3-hero">
        <h2>{s.move.gone(to)}</h2>
        <p>{kind === 'there' ? s.move.goneThere(to) : kind === 'bad' ? s.move.goneBad(to) : s.move.goneHelp(machine)}</p>
      </div>
      <Two names={[machine, to]} at={1} notes={[s.move.closed, kind === 'there' ? s.move.thereOnly : kind === 'bad' ? s.move.quiet : s.move.livesHere]} />
      {kind === 'bad' && (
        <div className="s3-acts r5-mid">
          <button type="button" className="btn ink r5-main" disabled={S.proof?.trying} onClick={proveAgain}>
            {s.move.tryAgain}
          </button>
        </div>
      )}
      <ul className="s3-list">
        <Row name={s.move.wrong} small={s.move.wrongHelp(machine, to)}>
          <button type="button" className="btn" disabled={busy} onClick={() => void back()}>
            {s.move.back(machine)}
          </button>
        </Row>
      </ul>
    </>
  );
}

/** The new home, and the old one was off when he moved. Until it answers, it is looked for, to close it. */
function Waiting({ home, machine }: { home: HomeInfo; machine: string }) {
  const old = home.peer!.name;
  const search = (on: boolean) =>
    api()
      .homeSearch({ on })
      .then(() => {
        again();
        if (!on) tell(s.move.forgot(old), s.app.undo, () => void search(true));
      }, wrong);
  return (
    <>
      <div className="s3-hero">
        <h2>{s.move.waiting(old)}</h2>
        <p>{s.move.waitingHelp(here, old)}</p>
      </div>
      <Two names={[old, machine]} at={1} notes={[s.move.noWrite, s.move.livesHere]} />
      <ul className="s3-list">
        <Row name={s.move.exists(old)} small={s.move.forgetHelp}>
          <button type="button" className="btn" onClick={() => void search(false)}>
            {s.move.forget}
          </button>
        </Row>
      </ul>
    </>
  );
}

/** What «Otra computadora» shows while the board moves, or right after: null when nothing of that is going on. */
export function HomePane({ home, machine }: { home: HomeInfo; machine: string }) {
  if (home.state === 'moving' && home.moved_to) return <Moving home={home} machine={machine} />;
  if (home.state === 'closed' && home.moved_to) return <Gone home={home} machine={machine} />;
  if (home.state === 'open' && home.problem === 'unreachable' && home.peer) return <Waiting home={home} machine={machine} />;
  return null;
}

export const hasPane = (home: HomeInfo): boolean => (home.state === 'moving' || home.state === 'closed' ? !!home.moved_to : home.state === 'open' && home.problem === 'unreachable' && !!home.peer);
