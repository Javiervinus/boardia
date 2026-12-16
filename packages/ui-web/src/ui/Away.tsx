import { EASE, MS } from '@task-board/tokens';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../icons.tsx';
import { reduced } from '../motion.ts';
import { platform } from '../platform/index.ts';
import { combo, parse } from '../hotkey.ts';
import { counted, named, seers } from '../reach.ts';
import { S } from '../store.ts';
import { s } from '../strings/index.ts';
import { api, linked } from '../sync.ts';
import { given } from './Connect.tsx';
import { here } from './SettingsParts.tsx';

// The computer that keeps the board: the icon by the clock says who sees it, and quitting asks only when someone would stop seeing it.
// On the others the icon stays too, for the shortcut that jots a task from any app.

const EVERY = 60_000;
/** Until the board answers the first time. */
const SOON = 2_000;
/** Who would stop seeing the board, as the first close says it. Empty: nobody. */
let who = { who: '', many: false };

async function say(): Promise<boolean> {
  if (!platform.tray || !given.host || !linked()) return false;
  try {
    const [home, mine] = await Promise.all([api().home(), api().me()]);
    const tokens = mine.owner ? await api().tokens() : [];
    const them = seers(tokens, mine.token_id);
    who = home.visible ? named(them) : { who: '', many: false };
    platform.tray.status(home.visible ? s.tray.on(counted(them)) : s.tray.only(here), who.who ? s.tray.quit(who.who, who.many) : '');
    return true;
  } catch {
    // The board does not answer now: the icon keeps what it said.
    return false;
  }
}

/** Tells the icon who sees the board, every minute once the board answers. Only in the app that keeps it. */
export function watchTray(): void {
  if (!platform.tray) return;
  const next = async () => setTimeout(() => void next(), (await say()) ? EVERY : SOON);
  void next();
}

let open: (() => void) | null = null;
/** The window is closing for the first time: here while others see the board (without anyone, it just goes), elsewhere once for the shortcut. */
export function firstClose(): void {
  if (!platform.tray) return;
  platform.tray.heard();
  if (!open || (given.host && !who.who)) return void platform.tray.away(false);
  open();
}

/** The shortcut that still works with the window closed, as he reads it. Empty while another app has it. */
function keys(): string {
  const keys = S.hotkey && !S.hotkey.taken && parse(S.hotkey.keys);
  return keys ? combo(keys, platform.os) : '';
}

/** Then the window flies to the icon: up on the Mac, down on Windows. With less motion it fades where it is. */
async function fly(): Promise<void> {
  const win = document.getElementById('window');
  let motion: Animation | null = null;
  if (win) {
    win.inert = true;
    const r = win.getBoundingClientRect();
    const x = innerWidth - 60 - (r.left + r.width / 2);
    const y = (platform.os === 'mac' ? -r.height / 2 : innerHeight + 20) - (r.top + r.height / 2);
    motion = reduced()
      ? win.animate([{ opacity: 1 }, { opacity: 0 }], { duration: MS.mid, fill: 'forwards' })
      : win.animate([{ transform: 'none', opacity: 1 }, { opacity: 1, offset: 0.5 }, { transform: `translate(${x}px, ${y}px) scale(0.04)`, opacity: 0 }], { duration: MS.long, easing: EASE.move, fill: 'forwards' });
    await motion.finished.catch(() => {});
  }
  await platform.tray!.away(true).catch(() => {});
  // Hidden now: the page comes back whole for the next time it opens.
  setTimeout(() => {
    motion?.cancel();
    if (win) win.inert = false;
  }, 200);
}

/** «Boardia sigue encendido». One button; Return, Esc and Space do the same. */
export function Away() {
  const [shown, show] = useState(false);
  const [leaving, leave] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const mac = platform.os === 'mac';
  useEffect(() => {
    open = () => show(true);
    return () => void (open = null);
  }, []);
  useEffect(() => {
    if (!shown || !box.current) return;
    const win = document.getElementById('window');
    if (win) win.inert = true;
    const section = box.current.querySelector('section')!;
    if (!reduced())
      if (mac) section.animate([{ transform: 'translateY(calc(-100% - 12px))' }, { transform: 'none' }], { duration: MS.mid, easing: EASE.out });
      else {
        box.current.animate([{ opacity: 0 }, { opacity: 1 }], { duration: MS.short, easing: EASE.out });
        section.animate([{ opacity: 0, transform: 'scale(1.04)' }, { opacity: 1, transform: 'none' }], { duration: MS.mid, easing: EASE.out });
      }
    box.current.querySelector('button')!.focus({ preventScroll: true });
  }, [shown]);
  if (!shown) return null;

  const end = async () => {
    if (leaving) return;
    leave(true);
    const section = box.current!.querySelector('section')!;
    const out = reduced() ? null : mac ? section.animate([{ transform: 'none' }, { transform: 'translateY(calc(-100% - 12px))' }], { duration: MS.short, easing: EASE.out, fill: 'forwards' }) : box.current!.animate([{ opacity: 1 }, { opacity: 0 }], { duration: MS.short, fill: 'forwards' });
    await out?.finished.catch(() => {});
    show(false);
    leave(false);
    await fly();
  };

  return createPortal(
    <div
      ref={box}
      className="r6-sheet"
      onKeyDown={(e) => {
        if (['Enter', 'Escape', ' '].includes(e.key)) {
          e.preventDefault();
          e.stopPropagation();
          void end();
        }
        if (e.key === 'Tab') {
          e.preventDefault();
          // The Mac opens it as a sheet's default button, without a ring; Tab shows the system's.
          box.current!.dataset.keys = '';
        }
      }}
    >
      <section role="alertdialog" aria-modal="true" aria-labelledby="r6-told" aria-describedby="r6-told-text">
        <i>
          <Icon name="board" />
        </i>
        <div>
          <h2 id="r6-told">{s.tray.told}</h2>
          <p id="r6-told-text">{given.host ? s.tray.toldHelp(who.who, who.many) : s.tray.toldKeys(keys())}</p>
        </div>
        <footer>
          <button type="button" onClick={() => void end()}>
            {s.tray.ok}
          </button>
        </footer>
      </section>
    </div>,
    document.body,
  );
}
