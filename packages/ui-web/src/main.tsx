import '@fontsource-variable/inter/index.css';
import './app.css';
import './list.css';
import './life.css';
import './center.css';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { listenToHands } from './drag.ts';
import { listenToKeys } from './keys.ts';
import { startReminders } from './life.ts';
import { platform } from './platform/index.ts';
import { showTab } from './settings.ts';
import { centerKey } from './center.ts';
import { alone, floating, lining, loadPicture, loadPrefs, S, update } from './store.ts';
import { arrived, connect, nextAddress, openLink } from './sync.ts';
import { choose, paint, tell, type Choice } from './theme.ts';
import { App, SettingsWindow } from './ui/App.tsx';
import { FloatLine, FloatWindow } from './ui/Float.tsx';
import { watchTray } from './ui/Away.tsx';
import { given, pair } from './ui/Connect.tsx';
import { Guard } from './ui/Guard.tsx';

const root = document.documentElement;
root.dataset.os = platform.os;
if (platform.app) root.dataset.app = '';
paint();

/** The app may speak to any server until it knows its own. From there on, only to that one. */
function onlyTo(url: string): void {
  if (!platform.app) return;
  const meta = document.createElement('meta');
  meta.httpEquiv = 'Content-Security-Policy';
  // The board may be proving it lives at a new address: until it does, the app can ask it, and nothing else.
  const next = nextAddress();
  meta.content = `connect-src ipc: http://ipc.localhost ${new URL(url).origin}${next ? ` ${next}` : ''}; media-src ${new URL(url).origin}; frame-src ${new URL(url).origin}`;
  document.head.append(meta);
}

/** The shortcut to write from any app belongs to this computer: the window and its settings know whether it is free. */
function watchHotkey(): void {
  const keys = platform.hotkey;
  if (!keys) return;
  keys.onChange((h) => update(() => (S.hotkey = h)));
  void keys.get().then((h) => update(() => (S.hotkey = h)), () => {});
}

async function start(): Promise<void> {
  watchHotkey();
  // With a picture of the last time, the first frame is already the board.
  // If it cannot be drawn, the guard forgets it: the app goes on to the server and never stays empty.
  loadPrefs();
  if (loadPicture()) S.mode = 'ready';
  flushSync(() =>
    createRoot(document.getElementById('root')!).render(
      <Guard>
        <App />
      </Guard>,
    ),
  );
  listenToHands();
  listenToKeys();
  startReminders();
  // The app may have opened with a link, or opened again to follow one.
  if (platform.app) void openLink();
  // On the next frame, or soon if frames do not come: a hidden window on the Mac draws none.
  // The app also takes this as the sign that the page started; without it, it loads the page again.
  let told = false;
  const ready = () => {
    if (told) return;
    told = true;
    tell();
  };
  requestAnimationFrame(ready);
  setTimeout(ready, 300);

  const first = await platform.firstRun();
  Object.assign(given, first);
  if (first.host) watchTray();
  // Stays until it starts: the board shows how it was, and only reads.
  if (first.error) update(() => Object.assign(S, { hostError: first.error, offline: S.at || new Date().toISOString() }));
  if (first.key) await arrived(first.url, first.key, first.instance ?? '');
  const saved = await platform.secureStore.read().catch(() => null);
  if (saved) {
    onlyTo(saved.url);
    return connect(saved);
  }
  // This computer keeps the board and the keychain lost its key: the server gives a new code.
  if (first.host && platform.host)
    try {
      const local = await platform.host.pair();
      return await pair(local.url, local.code);
    } catch {
      // The board does not answer: the form stays.
    }
  if (first.code)
    try {
      return await pair(first.url, first.code);
    } catch {
      // Used or too old: the form takes another one.
    }
  update(() => (S.mode = 'connect'));
}

async function startSettings(): Promise<void> {
  // The settings need the server from their first frame: its key comes before anything is drawn.
  const saved = await platform.secureStore.read().catch(() => null);
  if (!saved) return platform.window.close();
  const linking = connect(saved);
  watchHotkey();
  showTab(location.hash.slice('#settings='.length));
  try {
    flushSync(() => createRoot(document.getElementById('root')!).render(<SettingsWindow />));
  } finally {
    // Right away and not on the next frame: a hidden window on the Mac draws no frames, so it would never show.
    // Even if drawing fails the window shows, so a click on «Ajustes» is never silent.
    tell();
  }
  platform.onCommand((id) => {
    const [what, value = ''] = id.split(/:(.*)/);
    if (what === 'tab') showTab(value);
    else if (what === 'theme') choose(value as Choice);
    else if (what === 'undo' || what === 'redo') document.execCommand(what);
  });
  document.addEventListener('contextmenu', (e) => (e.target as Element).closest('input') || e.preventDefault());
  return linking;
}
/** The box over the other apps: hidden from the start, so the shortcut finds it drawn. It always writes in «Por ordenar». */
async function startFloat(): Promise<void> {
  root.dataset.float = '';
  if (platform.float?.split) root.dataset.split = '';
  if (platform.float?.systemTint) root.dataset.tint = 'system';
  loadPrefs();
  if (loadPicture()) S.mode = 'ready';
  flushSync(() => createRoot(document.getElementById('root')!).render(<FloatWindow />));
  document.addEventListener('keydown', (e) => void centerKey(e), true);
  platform.onCommand((id) => {
    const [what, value = ''] = id.split(/:(.*)/);
    if (what === 'theme') choose(value as Choice);
    else if (what === 'undo' || what === 'redo') document.execCommand(what);
  });
  document.addEventListener('contextmenu', (e) => (e.target as Element).closest('input, textarea') || e.preventDefault());
  const saved = await platform.secureStore.read().catch(() => null);
  // Not paired yet: the box still opens, and what he writes waits on this computer until it is.
  if (!saved) return update(() => (S.offline = new Date().toISOString()));
  onlyTo(saved.url);
  await connect(saved);
}
/** Windows: the confirmation of the box, in its own window. It only needs the look. */
function startLine(): void {
  root.dataset.float = 'line';
  createRoot(document.getElementById('root')!).render(<FloatLine />);
  platform.onCommand((id) => {
    const [what, value = ''] = id.split(/:(.*)/);
    if (what === 'theme') choose(value as Choice);
  });
}
void (lining ? startLine() : floating ? startFloat() : alone ? startSettings() : start());
