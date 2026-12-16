import { ApiError } from '@task-board/core';
import { EASE, MS } from '@task-board/tokens';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { lastInputWasKeyboard } from '../menu.ts';
import { reduced } from '../motion.ts';
import { forgetHere, hold, readPassword } from '../password.ts';
import { platform } from '../platform/index.ts';
import { s } from '../strings/index.ts';
import { api, reason } from '../sync.ts';

export const quiet = () => reduced() || lastInputWasKeyboard();

/** Only what is new eases in. The rest stays where it is. */
export const ease = (el: Element | null, y = -4, duration: number = MS.short): void => void (el && !reduced() && el.animate([{ opacity: 0, transform: `translateY(${y}px)` }, { opacity: 1, transform: 'none' }], { duration, easing: EASE.out }));

export const live = { refetchOnMount: 'always' } as const;
export const useMe = () => useQuery({ queryKey: ['me'], queryFn: () => api().me(), ...live });
export const useStorage = () => useQuery({ queryKey: ['storage'], queryFn: () => api().storage(), ...live });
export const Away = () => <p className="s3-note">{s.settings.offline}</p>;

/** «esta Mac», «este PC». */
export const here = s.here[platform.os];

// What the window says at its foot.

interface Tale {
  text: string;
  action?: string | undefined;
  run?: (() => void) | undefined;
}
let setTale: (tale: Tale | null) => void = () => {};
let taleTimer = 0;
export function tell(text: string, action?: string, run?: () => void): void {
  clearTimeout(taleTimer);
  setTale({ text, action, run });
  taleTimer = window.setTimeout(() => setTale(null), action ? 7000 : 3200);
}
export const wrong = (error: unknown): void => tell(reason(error));

export function Tell() {
  const [tale, set] = useState<Tale | null>(null);
  const last = useRef<Tale>({ text: '' });
  if (tale) last.current = tale;
  useEffect(() => {
    setTale = set;
    return () => {
      clearTimeout(taleTimer);
      setTale = () => {};
    };
  }, []);
  const { text, action, run } = last.current;
  return (
    <div className={tale ? 's3-tell in' : 's3-tell'} role="status">
      <span>{text}</span>
      {action && (
        <button
          type="button"
          onClick={() => {
            set(null);
            run?.();
          }}
        >
          {action}
        </button>
      )}
    </div>
  );
}

/** One field in the place of a row. `save` answers false to stay open. */
export function Form({ label, save, cancel, also, go = s.settings.save, doing, ...input }: { label: string; save: (value: string, also: string) => Promise<boolean | void>; cancel?: () => void; also?: React.ComponentProps<'input'>; go?: string; doing?: string } & Omit<React.ComponentProps<'input'>, 'ref'>) {
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="s3-form"
      ref={easeForm}
      noValidate
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !cancel) return;
        e.stopPropagation();
        cancel();
      }}
      onSubmit={(e) => {
        e.preventDefault();
        if (busy) return;
        const [field, second] = e.currentTarget.querySelectorAll('input');
        setBusy(true);
        save(field!.value.trim(), second?.value.trim() ?? '')
          .catch((error: unknown) => (wrong(error), false))
          .then((done) => {
            setBusy(false);
            if (done === false) (second && field!.value ? second : field!).focus();
          });
      }}
    >
      <input aria-label={label} autoComplete="off" spellCheck={false} autoFocus readOnly={busy} {...input} />
      {also && <input autoComplete="off" spellCheck={false} {...also} />}
      <button type="submit" className="btn ink" disabled={busy}>
        {busy && doing ? doing : go}
      </button>
      {cancel && (
        <button type="button" className="btn" onClick={cancel}>
          {s.settings.cancel}
        </button>
      )}
    </form>
  );
}
const easeForm = (el: Element | null) => ease(el);

/** A row with a name, what it means and what can be done. */
export const Row = ({ name, small, children }: { name: string; small?: React.ReactNode; children?: React.ReactNode }) => (
  <li>
    <div className="s3-two">
      <b>{name}</b>
      {small && <small>{small}</small>}
    </div>
    {children}
  </li>
);

/** The password this device keeps, checked with the board. When it no longer opens the copies, this device stops saying it has it. */
export async function takePassword(board: string): Promise<string | null> {
  try {
    const text = await readPassword(board);
    if (text) hold(text);
    else tell(s.copies.notHere(here));
    return text;
  } catch (error) {
    if (error instanceof ApiError && error.code === 'backup_wrong_passphrase') {
      forgetHere(board);
      tell(s.copies.stale(here));
    } else if (error instanceof Error) wrong(error);
    else tell(s.copies.closed(here));
    return null;
  }
}

/** Nothing stays in memory with the pane closed. A browser has no other place for what was typed. */
export const useForget = (): void => useEffect(() => () => void (platform.passwords && hold('')), []);
