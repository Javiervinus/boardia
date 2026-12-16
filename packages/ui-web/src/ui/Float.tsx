import { EASE, MS } from '@task-board/tokens';
import { QueryClientProvider } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { centerOpen, closeCenter, openCenter, whenFloatSaves, type FloatSaved } from '../center.ts';
import { popupOpen } from '../menu.ts';
import { reduced } from '../motion.ts';
import { platform } from '../platform/index.ts';
import { S, useBoard } from '../store.ts';
import { s } from '../strings/index.ts';
import { details } from '../sync.ts';
import { Center } from './Center.tsx';
import { Popups } from './Popups.tsx';
import { Icon } from '../icons.tsx';

// Round 7: the window of the box over the other apps. It covers the screen where the pointer is, transparent; the
// panel of Crear sits near the top, as the system's own search. Saved, one line stays where the box was, and then goes
// to where the task lives: to its row if the board was in front, to the icon by the clock if there is one, or it fades.

/** How long the line stays. The pointer over it holds it; once it leaves, a little more. */
const HOLD = 2600;
const AFTER = 1200;

interface Pill extends FloatSaved {
  n: number;
}
let pills = 0;

const float = () => platform.float!;

export function FloatWindow() {
  useBoard();
  const [pill, setPill] = useState<Pill | null>(null);
  /** A save is on its way: the window waits for its line. */
  const saving = useRef(false);
  /** How the box closed: by him (Esc, a click outside), so he goes back to his app; or because another app took the focus. */
  const back = useRef(true);
  const now = useRef<Pill | null>(null);
  now.current = pill;

  useEffect(() => {
    whenFloatSaves({
      start: () => void (saving.current = true),
      end: (saved) => {
        saving.current = false;
        // On Windows the confirmation has a window of its own, over the screen: this one is only the box.
        if (saved && float().split) float().line(saved);
        else if (saved) setPill({ ...saved, n: ++pills });
        else if (!S.center) void float().hide(true);
      },
    });
    float().on((what) => {
      back.current = true;
      if (what === 'toggle' && centerOpen()) return closeCenter();
      setPill(null);
      openCenter('make', { float: true });
    });
    // Another app came to the front: the box goes, and keeps what he wrote for next time.
    // A menu of the system may take the focus for a moment: only a focus that stays away closes it.
    let blur = 0;
    float().onBlur(() => {
      clearTimeout(blur);
      blur = window.setTimeout(() => {
        if (document.hasFocus() || !centerOpen() || popupOpen()) return;
        back.current = false;
        closeCenter();
      }, 120);
    });
    return () => whenFloatSaves(null);
  }, []);

  // The panel is gone and nothing is left to say: the window hides.
  const had = useRef(false);
  useEffect(() => {
    if (S.center) return void (had.current = true);
    if (!had.current) return;
    had.current = false;
    if (saving.current || now.current) return;
    void float().hide(back.current);
  }, [S.center]);

  const gone = () => {
    setPill(null);
    if (!S.center) void float().hide(false);
  };

  return (
    <QueryClientProvider client={details}>
      <div className="r7-float">
        {S.center && <Center key={S.center.n} />}
        {pill && <Line key={pill.n} pill={pill} gone={gone} />}
      </div>
      <Popups />
    </QueryClientProvider>
  );
}

/** Windows: the window of the confirmation, over the screen where the box was. It never takes the focus. */
export function FloatLine() {
  const [pill, setPill] = useState<Pill | null>(null);
  useEffect(() => {
    float().onLine((saved) => setPill({ ...saved, n: ++pills }));
    // The box opens again: the confirmation of the one before goes.
    float().on(() => setPill(null));
  }, []);
  const gone = () => {
    setPill(null);
    void float().hide(false);
  };
  return <div className="r7-float">{pill && <Line key={pill.n} pill={pill} gone={gone} />}</div>;
}

function Line({ pill, gone }: { pill: Pill; gone: () => void }) {
  const el = useRef<HTMLDivElement>(null);
  const stop = useRef(() => {});
  useLayoutEffect(() => {
    const node = el.current!;
    if (!reduced()) node.animate([{ opacity: 0, transform: 'scale(.94)' }, { opacity: 1, transform: 'none' }], { duration: MS.mid, easing: EASE.out });
    // He goes back to his app at once; only the line takes the pointer, the rest of the screen is his again.
    float().back();
    const r = node.getBoundingClientRect();
    float().hit({ x: r.left, y: r.top, w: r.width, h: r.height });
    let timer = 0;
    let done = false;
    const end = () => {
      if (done) return;
      done = true;
      gone();
    };
    const away = async () => {
      if (done) return;
      const fade = () => node.animate([{ opacity: 1 }, { opacity: 0 }], { duration: MS.mid, easing: 'linear', fill: 'forwards' }).finished.catch(() => {});
      const to = await float().target().catch(() => ({ front: false, tray: null }));
      if (done) return;
      if (to.front && pill.see && pill.project) {
        await fade();
        float().tell(`bump:${pill.project}`);
      } else if (to.tray && !reduced()) {
        const t = to.tray;
        const a = node.getBoundingClientRect();
        const dx = t.x + t.w / 2 - (a.left + a.width / 2);
        const dy = t.y + t.h / 2 - (a.top + a.height / 2);
        const k = Math.max(t.h / a.height, 0.12) * 0.6;
        await node
          .animate([{ transform: 'none', opacity: 1 }, { opacity: 1, offset: 0.55 }, { transform: `translate(${dx}px, ${dy}px) scale(${k})`, opacity: 0 }], { duration: MS.long + 60, easing: EASE.move, fill: 'forwards' })
          .finished.catch(() => {});
      } else await fade();
      end();
    };
    const wait = (ms: number) => {
      clearTimeout(timer);
      timer = window.setTimeout(() => void away(), ms);
    };
    stop.current = () => clearTimeout(timer);
    node.onpointerenter = () => clearTimeout(timer);
    node.onpointerleave = () => wait(AFTER);
    wait(HOLD);
    return () => {
      done = true;
      clearTimeout(timer);
    };
  }, []);
  const see = () => {
    stop.current();
    float().tell(`see:${pill.see}`);
    gone();
  };
  return (
    <div ref={el} className="r7-pill" role="status">
      <i>
        <Icon name="check" />
      </i>
      <span>{pill.text}</span>
      {pill.see && (
        <button type="button" onClick={see}>
          {s.center.see}
        </button>
      )}
    </div>
  );
}
