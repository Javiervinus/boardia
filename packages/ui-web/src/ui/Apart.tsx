import { ApiError, type HomeCompare, type HomeInfo } from '@task-board/core';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { apartSay, sideSay, whoWrote } from '../apart.ts';
import { hold, inHand, keep, newPassword, useKept } from '../password.ts';
import { platform } from '../platform/index.ts';
import { S, update } from '../store.ts';
import { s } from '../strings/index.ts';
import { api, details } from '../sync.ts';
import { markKept, MyPassword } from './Backup.tsx';
import { Two } from './MoveState.tsx';
import { copyPassword, PassCard, Sheet, Words } from './Password.tsx';
import { here, live, Row, takePassword, tell, wrong } from './SettingsParts.tsx';

type Keep = 'here' | 'there';

/** Right after choosing, when the app made the password for it: the board that goes on, and the computer that has the file. */
let made: { name: string; where: string } | null = null;
export const setMade = (next: typeof made): void => update(() => (made = next));
export const madeNow = (): boolean => !!made;

/** The password the app made to close the other board. It shows once; leaving the tab ends it. */
export function Kept({ board }: { board: string }) {
  const kept = useKept(board);
  const [copied, setCopied] = useState(false);
  const text = inHand();
  if (!made) return null;
  return (
    <>
      <div className="s3-hero">
        <h2>{s.move.kept(made.name)}</h2>
        <p>{s.move.keptHelp(made.where)}</p>
      </div>
      {text && (
        <section className="r5-pass">
          <h3>{s.copies.yours}</h3>
          <Words text={text} enter />
          <p>{kept.data ? s.move.keptSafe(here) : s.move.keptAlone}</p>
          <div>
            <button
              type="button"
              className={copied ? 'btn' : 'btn ink'}
              onClick={() =>
                void copyPassword(text).then((ok) => {
                  if (!ok) return;
                  setCopied(true);
                  markKept();
                })
              }
            >
              {s.copies.copy}
            </button>
          </div>
        </section>
      )}
    </>
  );
}

const counted = (side: HomeCompare['here'] | null): string => {
  if (!side) return '';
  const { n, agents, me } = whoWrote(side);
  return s.move.changes(n, agents, me);
};

/** The old home got changes by itself after the move. His board goes on here; he can keep it, or use the other one. Neither is deleted. */
export function Apart({ home, machine, board }: { home: HomeInfo; machine: string; board: string }) {
  const old = home.peer!.name;
  const compare = useQuery({ queryKey: ['home', 'changes'], queryFn: () => api().homeChanges(), ...live });
  const state = useQuery({ queryKey: ['backups'], queryFn: () => api().backupState(), ...live });
  const kept = useKept(board);
  const [busy, setBusy] = useState<Keep | null>(null);
  const [asking, ask] = useState<Keep | null>(null);
  /** Only in a browser, for a board without a password: he keeps the words before the file closes with them. */
  const [draft, setDraft] = useState<Keep | null>(null);
  const [sheet, setSheet] = useState(false);
  const c = compare.data;
  const b = state.data;
  if (!c || !b) return null;

  const close = async (which: Keep, text: string, fresh: boolean) => {
    // `where`: the computer that keeps the other board in the file.
    const { where } = await api().homeChoose({ keep: which, passphrase: text });
    void details.invalidateQueries({ queryKey: ['home'] });
    void details.invalidateQueries({ queryKey: ['backups'] });
    // The line under the board says it no more; the live channel tells the rest a moment later.
    update(() => (S.apart = null));
    const name = which === 'here' ? machine : old;
    if (fresh) setMade({ name, where });
    else tell(s.move.chose(name));
  };
  /** A password nobody had: kept in this device, and the copies will use it. */
  const first = async (which: Keep, text: string, safe: boolean) => {
    await keep(board, text).catch(() => {
      throw new ApiError(422, 'backup_passphrase', s.copies.notSaved(here));
    });
    await api().setPassphrase({ passphrase: text });
    if (safe) await api().patchBackups({ kept: true });
    await close(which, text, !safe);
  };
  const choose = async (which: Keep, typed?: string) => {
    setBusy(which);
    ask(null);
    try {
      if (typed) await close(which, typed, false);
      else if (!b.passphrase) {
        hold(inHand() || (kept.data && (await platform.passwords!.read(board))) || (await newPassword()));
        if (platform.passwords) await first(which, inHand(), false);
        else setDraft(which);
      } else {
        const text = inHand() || (kept.data ? await takePassword(board) : null);
        if (text) await close(which, text, false);
        else ask(which);
      }
    } catch (error) {
      wrong(error);
    }
    setBusy(null);
  };
  const ready = () => {
    const which = draft!;
    setDraft(null);
    setBusy(which);
    void first(which, inHand(), true)
      .catch(wrong)
      .finally(() => setBusy(null));
  };

  if (draft)
    return (
      <>
        <div className="s3-hero">
          <h2>{s.move.before}</h2>
          <p>{s.move.beforeHelp}</p>
        </div>
        <PassCard enter seen help={s.copies.alone} copy={() => void copyPassword(inHand()).then((ok) => ok && ready())} print={() => setSheet(true)}>
          <button type="button" className="btn r5-hide" onClick={() => (setDraft(null), hold(''))}>
            {s.settings.cancel}
          </button>
        </PassCard>
        {sheet && <Sheet text={inHand()} place={undefined} close={(printed) => (setSheet(false), printed && ready())} />}
      </>
    );

  return (
    <>
      <div className="s3-hero">
        <h2>{s.move.apart(machine)}</h2>
        <p>{apartSay(c, old, s.move.one)}</p>
      </div>
      <Two names={[old, machine]} at={1} notes={[counted(c.there), counted(c.here)]} />
      <ul className="s3-list r6-diff">
        <Row name={s.move.onlyIn(machine)} small={sideSay(c.here)} />
        {c.there && <Row name={s.move.onlyIn(old)} small={sideSay(c.there)} />}
      </ul>
      <div className="s3-acts r5-go">
        <button type="button" className="btn ink r5-main" disabled={!!busy} onClick={() => void choose('here')}>
          {busy === 'here' ? s.move.choosing : s.move.keepHere}
        </button>
        <button type="button" className="btn" disabled={!!busy || !c.there} onClick={() => void choose('there')}>
          {busy === 'there' ? s.move.choosing : s.move.useThere(old)}
        </button>
      </div>
      {asking ? (
        <div className="r5-ask">
          <MyPassword board={board} done={(text) => void choose(asking, text)} cancel={() => ask(null)} />
          <p>{s.move.asking}</p>
        </div>
      ) : (
        <p className="s3-note">{s.move.aside}</p>
      )}
    </>
  );
}
