import { useEffect, useRef, useState } from 'react';
import { aloud, combo, held, MOD_KEYS, parse, parts, sig, why, type Keys } from '../hotkey.ts';
import { platform } from '../platform/index.ts';
import { S, update } from '../store.ts';
import { s } from '../strings/index.ts';
import { tell } from './SettingsParts.tsx';

// Round 7, Ajustes › Dispositivos › this computer: the shortcut that opens the box from any app, and a recorder to
// change it. One the system or most apps already use is refused with the reason; one another app took, by the system.

type Held = Omit<Keys, 'code'>;
const any = (h: Held | null): h is Held => !!h && (h.ctrl || h.alt || h.shift || h.meta);

export function Kbd({ keys }: { keys: Partial<Keys> }) {
  return (
    <span className="r7-kbd" role="img" aria-label={parts(keys, platform.os, true).join(' ')}>
      {parts(keys, platform.os).map((x, i) => (
        <kbd key={i}>{x}</kbd>
      ))}
    </span>
  );
}

/** The row, only where the app registers the shortcut. `ask`: «Elegir» in the line at the bottom brings him here, recording. */
export function HotkeyRow({ ask }: { ask: unknown }) {
  const state = S.hotkey;
  const [rec, setRec] = useState(false);
  const [now, setNow] = useState<Held | null>(null);
  const [err, setErr] = useState('');
  const button = useRef<HTMLButtonElement>(null);
  const os = platform.os;
  const keys = state && parse(state.keys);

  const start = () => {
    setRec(true);
    setNow(null);
    setErr('');
  };
  const stop = () => {
    setRec(false);
    setNow(null);
    setErr('');
  };

  useEffect(() => {
    if (!ask || !state) return;
    start();
    button.current?.scrollIntoView({ block: 'center' });
    button.current?.focus({ preventScroll: true });
  }, [ask, !!state]);

  // While it records, every key is his: nothing else in the window hears it.
  useEffect(() => {
    if (!rec) return;
    let asking = false;
    const hear = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      const h = held(e);
      if (MOD_KEYS.includes(e.key)) return setNow(any(h) ? h : null);
      if (e.type !== 'keydown' || e.repeat || asking) return;
      if (!any(h) && (e.key === 'Escape' || e.key === 'Tab')) return stop();
      const k = { ...h, code: e.code };
      setNow(null);
      const no = why(k, os);
      if (no) return setErr(no);
      asking = true;
      void platform
        .hotkey!.set(sig(k))
        .then(
          (got) => {
            if (got.taken) return setErr(s.hotkey.takenRow(combo(k, os)));
            update(() => (S.hotkey = got));
            stop();
            tell(s.hotkey.done(combo(k, os)));
          },
          () => setErr(s.hotkey.takenRow(combo(k, os))),
        )
        .finally(() => (asking = false));
    };
    addEventListener('keydown', hear, true);
    addEventListener('keyup', hear, true);
    return () => {
      removeEventListener('keydown', hear, true);
      removeEventListener('keyup', hear, true);
    };
  }, [rec]);

  if (!platform.hotkey || !state || !keys) return null;
  const small = err ? <span className="warn">{err}</span> : rec ? s.hotkey.recording : state.taken ? <span className="warn">{s.hotkey.takenRow(combo(keys, os))}</span> : s.hotkey.works;
  return (
    <li className="r7-set">
      <div className="s3-two">
        <b>{s.hotkey.name}</b>
        <small aria-live="polite">{small}</small>
      </div>
      <button
        ref={button}
        type="button"
        className={`r7-rec${rec ? ' on' : ''}${state.taken && !rec ? ' off' : ''}`}
        aria-label={rec ? s.hotkey.listening : s.hotkey.label(aloud(keys, os))}
        onClick={() => (rec ? stop() : start())}
      >
        {rec ? any(now) ? <Kbd keys={now} /> : <span>{s.hotkey.press}</span> : <Kbd keys={keys} />}
      </button>
    </li>
  );
}
