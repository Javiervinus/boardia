import { ApiError, copyHeaders, type CopyInfo, type TakeOver } from '@task-board/core';
import { EASE, MS } from '@task-board/tokens';
import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { progressText, sizeText } from '../files.ts';
import { Icon } from '../icons.tsx';
import { reduced } from '../motion.ts';
import { platform } from '../platform/index.ts';
import { S, update } from '../store.ts';
import { s } from '../strings/index.ts';
import { api, reason, restoreDoor, startOver, reopenHere } from '../sync.ts';
import { Connect, Empty } from './Connect.tsx';
import { Two } from './MoveState.tsx';
import { here } from './SettingsParts.tsx';

/** The start of a copy is enough to know whether it opens, before sending gigabytes. */
const START = 4 * 1024 * 1024;

/** Each step eases in and takes the keyboard. */
export const arrive = (el: HTMLElement | null, duration: number = MS.mid): void => {
  if (!el) return;
  if (!reduced()) el.animate([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration, easing: EASE.out });
  (el.querySelector<HTMLElement>('input:not([type=file])') ?? el.querySelector('button'))?.focus({ preventScroll: true });
};

/** The screens that stop the way are whole screens: they rise slower. */
const whole = (el: HTMLElement | null): void => arrive(el, MS.long);

/** How often the full disk is asked again. */
const AGAIN = 5_000;
/** Where each system shows what takes the space. */
const STORAGE: Partial<Record<typeof platform.os, string>> = { mac: 'x-apple.systempreferences:com.apple.settings.Storage', win: 'ms-settings:storagesense' };

function send(file: File, passphrase: string | undefined, progress: (done: number) => void): Promise<CopyInfo> {
  return new Promise((done, fail) => {
    const { url, token } = restoreDoor();
    const request = new XMLHttpRequest();
    request.upload.onprogress = (e) => progress(e.loaded);
    request.onerror = () => fail(new Error(s.first.cut));
    request.onload = () => {
      try {
        const answer = JSON.parse(request.responseText);
        if (request.status < 300) done(answer);
        else fail(new ApiError(request.status, answer.error.code, answer.error.message, answer.error.details));
      } catch {
        fail(new Error(s.first.cut));
      }
    };
    request.open('POST', url);
    for (const [name, value] of Object.entries({ ...copyHeaders(passphrase), authorization: `Bearer ${token}` })) request.setRequestHeader(name, value);
    request.send(file);
  });
}

/** The projects fall into their places, one after another. */
function open(): void {
  flushSync(() => update(() => Object.assign(S, { restoring: false, view: 'home' })));
  document.querySelector<HTMLElement>('#side .row[data-p]')?.focus({ preventScroll: true });
  if (reduced()) return;
  [...document.querySelectorAll('#side .row[data-p], #ink-list li')].forEach((el, i) => el.animate([{ opacity: 0, transform: 'translateY(-18px)' }, { opacity: 1, transform: 'none' }], { duration: MS.long, delay: Math.min(i, 16) * 28, easing: EASE.out, fill: 'backwards' }));
}

/** Where the first screen opens: the board of this computer was just made for one of the two. */
export const opening: { at: 'pick' | 'zero' | 'file' } = { at: 'pick' };

type Step =
  | { at: 'pick' | 'zero' | 'newer' }
  | { at: 'file'; why?: string }
  | { at: 'pass'; file: File; bad?: boolean }
  | { at: 'run'; file: File; done: number }
  | { at: 'full'; file: File; passphrase: string | undefined; info: CopyInfo; room?: boolean }
  | { at: 'broken'; home: string | null }
  | { at: 'done'; took: TakeOver }
  | { at: 'join'; took: TakeOver; url: string }
  | { at: 'stuck'; why: string };

/** The file needs at least its own size free: compared before starting, and asked again while the disk is full. */
const fits = (file: File, info: CopyInfo): boolean => info.free == null || info.free >= file.size;

/** The first time: an empty board, or everything back from a copy. */
export function First() {
  const [step, go] = useState<Step>(() => {
    const at = opening.at;
    opening.at = 'pick';
    return { at };
  });
  const [over, setOver] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  const take = async (file: File | undefined, passphrase?: string) => {
    if (!file) return;
    let info: CopyInfo;
    try {
      info = await api().checkCopy(file.slice(0, START), passphrase);
    } catch (error) {
      const code = error instanceof ApiError ? error.code : '';
      if (code === 'backup_passphrase') return go({ at: 'pass', file });
      if (code === 'backup_wrong_passphrase') return go({ at: 'pass', file, bad: true });
      if (code === 'backup_newer') return go({ at: 'newer' });
      if (code === 'backup_cut') return go({ at: 'broken', home: null });
      return go({ at: 'file', why: reason(error) });
    }
    if (!fits(file, info)) return go({ at: 'full', file, passphrase, info });
    await bring(file, passphrase, info);
  };

  const bring = async (file: File, passphrase: string | undefined, info: CopyInfo) => {
    update(() => (S.restoring = true));
    go({ at: 'run', file, done: 0 });
    try {
      await send(file, passphrase, (done) => go({ at: 'run', file, done }));
      await startOver();
    } catch (error) {
      update(() => (S.restoring = false));
      const code = error instanceof ApiError ? error.code : '';
      // The disk filled while it came: the same screen waits for room, with what it says now.
      if (code === 'restore_no_space') return go({ at: 'full', file, passphrase, info: { ...info, free: 0 } });
      if (code === 'backup_cut') return go({ at: 'broken', home: info.home ?? null });
      return go({ at: 'file', why: (error as Error).message });
    }
    await settle();
  };

  // While the disk is full, it asks again; when there is room it says so, and starts on its own.
  useEffect(() => {
    if (step.at !== 'full') return;
    const now = step;
    let timer = 0;
    let gone = false;
    if (now.room) {
      timer = window.setTimeout(() => void bring(now.file, now.passphrase, now.info), MS.long * 3);
      return () => clearTimeout(timer);
    }
    const ask = async () => {
      const info = await api()
        .checkCopy(now.file.slice(0, START), now.passphrase)
        .catch(() => null);
      if (gone) return;
      if (info && fits(now.file, info)) go({ ...now, info, room: true });
      else if (info && info.free !== now.info.free) go({ ...now, info });
      else timer = window.setTimeout(ask, AGAIN);
    };
    timer = window.setTimeout(ask, AGAIN);
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [step]);

  /** The board arrived only to be read. Taking it closes the other home, or says why it could not. */
  const settle = async () => {
    try {
      go({ at: 'done', took: await api().takeOver() });
    } catch (error) {
      go({ at: 'stuck', why: reason(error) });
    }
  };

  const box = (children: React.ReactNode) => (
    <div className="f3" key={step.at} ref={step.at === 'full' || step.at === 'broken' ? whole : arrive}>
      {children}
    </div>
  );
  const another = (ink = '') => (
    <div className="f3-do">
      <button type="button" className={`btn ${ink}`} onClick={() => go({ at: 'file' })}>
        {s.first.another}
      </button>
    </div>
  );

  switch (step.at) {
    case 'zero':
      return <Empty />;
    case 'pick':
      return box(
        <>
          <h2>{s.first.title}</h2>
          <div className="f3-two">
            <button type="button" onClick={() => go({ at: 'zero' })}>
              <Icon name="plus" />
              <b>{s.first.zero}</b>
              <span>{s.first.zeroHelp}</span>
            </button>
            <button type="button" onClick={() => go({ at: 'file' })}>
              <Icon name="copies" />
              <b>{s.first.restore}</b>
              <span>{s.first.restoreHelp}</span>
            </button>
          </div>
        </>,
      );
    case 'file':
      return box(
        <>
          <h2>{s.first.choose}</h2>
          <input type="file" hidden ref={picker} onChange={(e) => void take(e.currentTarget.files?.[0])} />
          <button
            type="button"
            className={over ? 'f3-drop over' : 'f3-drop'}
            onClick={() => picker.current!.click()}
            onDragOver={(e) => {
              e.preventDefault();
              setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setOver(false);
              void take(e.dataTransfer.files[0]);
            }}
          >
            <Icon name="save" />
            <b>{s.first.drop}</b>
            <span>{s.first.browse}</span>
          </button>
          <p className="f3-bad warn" role="status">
            {step.why}
          </p>
          <div className="f3-do">
            <button type="button" className="btn" onClick={() => go({ at: 'pick' })}>
              {s.first.back}
            </button>
          </div>
        </>,
      );
    case 'pass': {
      const [, year, month, day] = /(\d{4})-(\d\d)-(\d\d)/.exec(step.file.name) ?? [];
      return box(
        <>
          <h2>{s.first.password}</h2>
          <p>
            {step.file.name}
            <br />
            {s.first.about(year ? new Date(+year, +month! - 1, +day!) : null, sizeText(step.file.size))}
          </p>
          <form
            className="s3-form"
            onSubmit={(e) => {
              e.preventDefault();
              const field = e.currentTarget.querySelector('input')!;
              if (!field.value) return;
              void take(step.file, field.value).then(() => field.isConnected && field.select());
            }}
          >
            <input type="password" aria-label={s.first.passwordLabel} aria-invalid={!!step.bad} aria-describedby="f3-bad" autoComplete="off" />
            <button type="submit" className="btn ink">
              {s.first.go}
            </button>
          </form>
          <p className="f3-bad warn" id="f3-bad" role="status">
            {step.bad && s.first.wrong}
          </p>
          {another()}
        </>,
      );
    }
    case 'run': {
      const { done, file } = step;
      return box(
        <>
          <h2>{s.first.bringing}</h2>
          <p className="num">{done < file.size ? progressText(done, file.size) : s.first.almost}</p>
          <div className="s3-bar" role="progressbar" aria-label={s.first.bringing} aria-valuenow={Math.round((Math.min(done, file.size) / file.size) * 100)}>
            <i style={{ width: '100%', transformOrigin: '0 0', transform: `scaleX(${Math.min(1, done / file.size)})` }} />
          </div>
        </>,
      );
    }
    case 'full': {
      const { file, info, room } = step;
      const free = info.free ?? 0;
      const link = STORAGE[platform.os];
      return box(
        <>
          <h2>{s.first.short(sizeText(Math.max(1, file.size - free)), here)}</h2>
          <p>{s.first.shortHelp(sizeText(file.size), sizeText(free), info.home ?? null)}</p>
          <p role="status">
            {room ? s.first.room : s.first.waiting}
          </p>
          <div className="f3-do">
            {link && (
              <button type="button" className="btn ink" onClick={() => platform.openExternal(link)}>
                {s.first.space}
              </button>
            )}
            <button type="button" className="btn" onClick={() => go({ at: 'file' })}>
              {s.first.back}
            </button>
          </div>
        </>,
      );
    }
    case 'broken':
      return box(
        <>
          <h2>{s.first.broken}</h2>
          <p>{s.first.brokenHelp(step.home)}</p>
          <p>{s.first.brokenNext}</p>
          <div className="f3-do">
            <button type="button" className="btn ink" onClick={() => go({ at: 'file' })}>
              {s.first.otherFile}
            </button>
          </div>
        </>,
      );
    case 'newer':
      return box(
        <>
          <h2>{s.first.newer}</h2>
          <p>{s.first.newerHelp}</p>
          {another('ink')}
        </>,
      );
    case 'stuck':
      return box(
        <>
          <h2>{s.first.stuck}</h2>
          <p className="f3-bad warn" role="status">
            {step.why}
          </p>
          <div className="f3-do">
            <button type="button" className="btn ink" onClick={() => void settle()}>
              {s.first.again}
            </button>
            <button type="button" className="btn" onClick={() => go({ at: 'file' })}>
              {s.first.another}
            </button>
          </div>
        </>,
      );
    case 'join':
      return <Connect back={() => go({ at: 'done', took: step.took })} url={step.url} />;
    case 'done': {
      const { home, result, brought, there } = step.took;
      const old = home.peer?.name ?? s.move.other;
      if (result === 'stale') {
        const name = there?.name ?? home.moved_to?.name ?? old;
        const url = there?.url ?? '';
        // In the browser, opening it there is going to its address; the app asks for a code, and for the address when it is not known.
        const join = platform.app ? () => go({ at: 'join', took: step.took, url }) : url ? () => location.assign(url) : null;
        return box(
          <>
            <h2>{s.first.stale}</h2>
            <p>{s.first.staleHelp(name)}</p>
            <Two names={[name, here]} notes={[s.first.lives, '']} />
            <div className="f3-do">
              {join && (
                <button type="button" className="btn ink" onClick={join}>
                  {s.first.openThere}
                </button>
              )}
              <button type="button" className={join ? 'btn' : 'btn ink'} onClick={() => go({ at: 'file' })}>
                {s.first.another}
              </button>
            </div>
          </>,
        );
      }
      if (result === 'diverged')
        return box(
          <>
            <h2>{s.first.twice}</h2>
            <p>{s.first.twiceHelp}</p>
            {another('ink')}
          </>,
        );
      const quiet = s.first.quiet(old);
      return box(
        <>
          <h2>{s.first.here}</h2>
          <p>
            {result === 'done' ? (
              s.first.brought(old, brought)
            ) : result === 'quiet' ? (
              <>
                {quiet[0]} <b>{quiet[1]}</b> {quiet[2]}
              </>
            ) : (
              s.first.noLink
            )}
          </p>
          <Two names={[old, home.name]} at={1} notes={[result === 'done' ? s.first.closed : result === 'quiet' ? s.first.silent : '', s.first.lives]} />
          {!home.url && <p className="r5-tip">{s.first.tip}</p>}
          <div className="f3-do">
            <button type="button" className="btn ink" onClick={open}>
              {s.first.see}
            </button>
          </div>
        </>,
      );
    }
  }
}

/** The move stayed halfway: the other one stopped answering while it took the board. Everything is still here. */
export function Half() {
  const [busy, setBusy] = useState(false);
  const info = S.homeInfo!;
  const me = info.name;
  const to = info.moved_to!.name;
  return (
    <div className="f3" ref={whole}>
      <h2>{s.move.half}</h2>
      <p>{s.move.halfHelp(to, me)}</p>
      <Two names={[me, to]} notes={[s.move.allHere, s.move.quiet]} />
      <div className="f3-do">
        <button
          type="button"
          className="btn ink"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void reopenHere().finally(() => setBusy(false));
          }}
        >
          {s.move.back(me)}
        </button>
        <button type="button" className="btn" onClick={() => update(() => (S.halfRead = true))}>
          {s.move.read}
        </button>
      </div>
      <p className="r5-back">{s.move.halfNext(to)}</p>
    </div>
  );
}
