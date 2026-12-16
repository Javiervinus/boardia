import { ApiError } from '@task-board/core';
import { MS } from '@task-board/tokens';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { progressText, sizeText } from '../files.ts';
import { hold, inHand, keep, newPassword, useKept } from '../password.ts';
import { platform } from '../platform/index.ts';
import { arrivals, localPort } from '../reach.ts';
import { openSettings } from '../settings.ts';
import { S, update } from '../store.ts';
import { s } from '../strings/index.ts';
import { api, details, reason, serverUrl } from '../sync.ts';
import { Apart, Kept, madeNow, setMade } from './Apart.tsx';
import { markKept, MyPassword } from './Backup.tsx';
import { copyPassword, PassCard, Sheet } from './Password.tsx';
import { hasPane, HomePane, Two } from './MoveState.tsx';
import { Far } from './Far.tsx';
import { Reach } from './Reach.tsx';
import { Away, ease, here, live, Row, takePassword, tell, useForget, useMe, useStorage, wrong } from './SettingsParts.tsx';

/** The file on its way to this device. It goes on when he looks at another tab. */
interface Job {
  id: string;
  name: string;
  size: number;
  done: number;
  total: number;
  saved: boolean;
}
let job: Job | null = null;
const set = (next: Job | null): void => update(() => (job = next));
const fail = (text: string): void => {
  set(null);
  tell(text);
};

async function save(passphrase: string): Promise<void> {
  const { id, path, name, size } = await api().singleBackupLink(passphrase);
  const mine = () => job?.id === id;
  const finish = () => mine() && set({ ...job!, saved: true });
  set({ id, name, size, done: 0, total: 0, saved: false });
  // In the app the system says when the file is whole. A browser shows it by itself.
  const off = platform.copyFile?.onSaved((ok) => {
    if (ok) finish();
    else if (mine()) fail(s.move.failed);
  });
  platform.saveFile(serverUrl() + path, name);
  let lost = 0;
  while (mine() && !job!.saved) {
    await new Promise((run) => setTimeout(run, 500));
    if (!mine() || job!.saved) break;
    try {
      const { done, total, state } = await api().singleBackupState(id);
      lost = 0;
      if (!mine() || job!.saved) break;
      set({ ...job!, done, total });
      if (state === 'failed') fail(s.move.failed);
      if (state === 'done' && !off) finish();
    } catch (error) {
      // A slow answer is not the end. Without any for ten seconds, it is.
      if (mine() && (error instanceof ApiError || ++lost > 20)) fail(reason(error));
    }
  }
  off?.();
}

/** `look`: «reach» opens on who sees the board, as from the icon by the clock. */
export function Move({ look }: { look?: string | undefined }) {
  const me = useMe();
  const home = useQuery({ queryKey: ['home'], queryFn: () => api().home(), ...live });
  /** Once the tab showed who sees the board, it stays there: the line closing is the news. */
  const reached = useRef(false);
  /** After a move, while someone still looks for the board at the old computer, the tab opens on who already arrived. It stays there. */
  const farred = useRef(false);
  const tokens = useQuery({ queryKey: ['tokens'], queryFn: () => api().tokens(), ...live, enabled: !!me.data?.owner && !!home.data?.since });
  const board = me.data?.instance_id;
  const kept = useKept(board);
  const storage = useStorage();
  const state = useQuery({ queryKey: ['backups'], queryFn: () => api().backupState(), ...live });
  const [busy, setBusy] = useState(false);
  const [asking, ask] = useState(false);
  /** Only in a browser, for a board without a password: he keeps the words before they close the file. */
  const [draft, setDraft] = useState(false);
  const [sheet, setSheet] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const at = job ? (job.saved ? 'done' : 'run') : 'none';
  const was = useRef(at);
  useForget();
  // The password the app made shows once: leaving the tab ends it.
  useEffect(() => () => setMade(null), []);
  useEffect(() => {
    if (was.current === at) return;
    was.current = at;
    ease(root.current!.querySelector('.s3-hero'));
    if (at === 'done') ease(root.current!.querySelector('.r5-steps'), 10, MS.long);
    root.current!.querySelector<HTMLElement>('.r5-main')?.focus({ preventScroll: true });
  });

  const b = state.data;
  if (!b || !board || !storage.data) return state.isError || me.isError || storage.isError ? <Away /> : null;
  const { machine } = storage.data;

  const go = async (text: string) => {
    ask(false);
    setDraft(false);
    await save(text).catch(wrong);
  };
  const first = async (text: string, safe: boolean) => {
    await keep(board, text).catch(() => {
      throw new ApiError(422, 'backup_passphrase', s.copies.notSaved(here));
    });
    // Only the file was asked for: the daily copies stay off.
    await api().patchBackups({ on: false });
    await api().setPassphrase({ passphrase: text });
    if (safe) await api().patchBackups({ kept: true });
    void details.invalidateQueries({ queryKey: ['backups'] });
    await go(text);
  };
  const start = async () => {
    setBusy(true);
    try {
      if (!b.passphrase) {
        hold(inHand() || (kept.data && (await platform.passwords!.read(board))) || (await newPassword()));
        if (platform.passwords) await first(inHand(), false);
        else setDraft(true);
      } else {
        const text = inHand() || (kept.data ? await takePassword(board) : null);
        if (text) await go(text);
        else ask(true);
      }
    } catch (error) {
      wrong(error);
    }
    setBusy(false);
  };
  const ready = () => void first(inHand(), true).catch(wrong);

  if (!job && !draft && madeNow())
    return (
      <div ref={root}>
        <Kept board={board} />
      </div>
    );

  if (!job && !draft && home.data?.state === 'open' && home.data.problem === 'diverged' && home.data.peer)
    return (
      <div ref={root}>
        <Apart home={home.data} machine={machine} board={board} />
      </div>
    );

  if (!job && !draft && home.data && hasPane(home.data))
    return (
      <div ref={root}>
        <HomePane home={home.data} machine={machine} />
      </div>
    );

  const far = !job && !draft && look !== 'reach' && home.data?.visible && home.data.since && tokens.data && me.data ? home.data : null;
  if (far && (farred.current || arrivals(tokens.data!, me.data!.token_id, far).missing.length)) {
    farred.current = true;
    return <Far home={far} me={localPort(serverUrl()) ? s.hereShe[platform.os] : far.name} />;
  }

  if (!job && !draft && home.data && (!home.data.visible || look === 'reach' || reached.current)) {
    reached.current = true;
    return <Reach home={home.data} />;
  }

  if (draft && !job)
    return (
      <div ref={root}>
        <div className="s3-hero">
          <h2>{s.move.before}</h2>
          <p>{s.move.beforeHelp}</p>
        </div>
        <PassCard enter seen help={s.copies.alone} copy={() => void copyPassword(inHand()).then((ok) => ok && ready())} print={() => setSheet(true)}>
          <button type="button" className="btn r5-hide" onClick={() => (setDraft(false), hold(''))}>
            {s.settings.cancel}
          </button>
        </PassCard>
        {sheet && <Sheet text={inHand()} place={undefined} close={(printed) => (setSheet(false), printed && ready())} />}
      </div>
    );

  if (job && !job.saved)
    return (
      <div ref={root}>
        <div className="s3-hero">
          <h2>{s.move.saving}</h2>
          <p className="num">{job.total ? progressText(job.done, job.total) : s.move.preparing}</p>
        </div>
        <Two names={[machine, s.move.other]} doc={job.total ? Math.min(1, job.done / job.total) : 0} />
        <div className="s3-acts r5-mid">
          <button
            type="button"
            className="btn r5-main"
            onClick={() => {
              void api().stopSingleBackup(job!.id).catch(() => {});
              fail(s.move.stopped);
            }}
          >
            {s.settings.cancel}
          </button>
        </div>
      </div>
    );

  if (job)
    return (
      <div ref={root}>
        <div className="s3-hero">
          <h2>{s.move.done}</h2>
          <p className="num">{s.disk.file(job.name, sizeText(job.total || job.size))}</p>
        </div>
        <Two names={[machine, s.move.other]} doc={1} />
        <ol className="s3-list r5-steps">
          <Row name={s.move.pass} small={s.move.passHelp}>
            {platform.copyFile && (
              <button type="button" className="btn r5-main" onClick={platform.copyFile.reveal}>
                {s.move.show[platform.os]}
              </button>
            )}
          </Row>
          <Row name={s.move.install} small={s.move.installHelp} />
          <Row name={s.move.write}>
            {(kept.data || inHand()) && (
              <button
                type="button"
                className="btn"
                onClick={() =>
                  void (async () => {
                    const text = inHand() || (await takePassword(board));
                    if (text && (await copyPassword(text)) && !b.kept) markKept();
                  })()
                }
              >
                {s.copies.copy}
              </button>
            )}
          </Row>
        </ol>
        <p className="s3-note">{s.move.closing(machine)}</p>
        <div className="s3-acts r5-mid">
          <button type="button" className="btn" onClick={() => set(null)}>
            {s.move.again}
          </button>
        </div>
      </div>
    );

  return (
    <div ref={root}>
      <div className="s3-hero">
        <h2>{s.move.lives(machine)}</h2>
        <p>{s.move.livesHelp}</p>
      </div>
      <Two names={[machine, s.move.other]} />
      <ul className="s3-list r5-ways">
        <Row name={s.move.take} small={s.move.takeHelp(sizeText(b.size))}>
          {!asking && (
            <button type="button" className="btn ink r5-main" disabled={busy} onClick={() => void start()}>
              {s.move.save}
            </button>
          )}
        </Row>
        {asking && (
          <li className="r5-ask">
            <MyPassword board={board} done={(text) => void go(text)} cancel={() => ask(false)} />
            <p>{s.move.ask}</p>
          </li>
        )}
        <Row name={s.move.also} small={s.move.alsoHelp(machine)}>
          <button type="button" className="btn" onClick={() => openSettings('devices', 'pair')}>
            {s.move.add}
          </button>
        </Row>
      </ul>
    </div>
  );
}
