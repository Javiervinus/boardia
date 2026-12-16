import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu } from '@tauri-apps/api/menu';
import { LogicalPosition } from '@tauri-apps/api/dpi';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { readImage, writeText } from '@tauri-apps/plugin-clipboard-manager';
import { openUrl } from '@tauri-apps/plugin-opener';
import { os } from './browser.ts';
import type { Area, FloatSaved, HotkeyState, LaneBar, MenuItems, Platform, SavedServer } from './index.ts';

type Item = NonNullable<MenuItems[number]>;
const textOf = (item: Item): string => (item.hint ? `${item.name}  ${item.hint}` : item.name);

const build = (items: MenuItems): Promise<(MenuItem | CheckMenuItem | PredefinedMenuItem | Submenu)[]> =>
  Promise.all(
    items.map(async (item) => {
      if (!item) return PredefinedMenuItem.new({ item: 'Separator' });
      const text = textOf(item);
      const enabled = !item.disabled;
      if (item.items) return Submenu.new({ text, enabled, items: await build(item.items) });
      const action = () => item.run?.();
      return item.on === undefined ? MenuItem.new({ text, enabled, action }) : CheckMenuItem.new({ text, enabled, action, checked: item.on });
    }),
  );

let openMenu: Menu | null = null;

/** In a frame, an answer that is not a file can not take the place of the board. */
function download(url: string): void {
  const frame = document.createElement('iframe');
  frame.hidden = true;
  frame.src = url;
  document.body.append(frame);
  setTimeout(() => frame.remove(), 60_000);
}

/** The real menus, clipboard and keychain of the system. */
export const tauri: Platform = {
  app: true,
  os,
  async readClipboardImage() {
    try {
      const image = await readImage();
      const { width, height } = await image.size();
      const canvas = new OffscreenCanvas(width, height);
      canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(await image.rgba()), width, height), 0, 0);
      await image.close();
      return new File([await canvas.convertToBlob({ type: 'image/png' })], 'captura.png', { type: 'image/png' });
    } catch {
      return null;
    }
  },
  copyText: (text) => writeText(text),
  openExternal: (url) => void openUrl(url),
  // The app decides where a download goes: to the downloads folder, or to a temporary one that opens at the end.
  saveFile: download,
  openFile: (url) => download(`${url}&open=1`),
  openerOf: (name) => invoke<string | null>('opener_of', { name }),
  popupMenu(items, { x, y, right }) {
    void (async () => {
      // The system measures the same rows before it opens: its right edge lands on the one of the button, it stays in the
      // window, and its frame, not its first row, starts at `y`. A right click keeps the system's place under the pointer.
      // On Windows it only takes the app's appearance and the right edge here; it moves itself as it appears.
      const rows = items.map((item) => (item ? { text: textOf(item), sub: !!item.items } : null));
      const none = { width: 0, inset: 0 };
      const [menu, box] = await Promise.all([
        Menu.new({ items: await build(items) }),
        invoke<{ width: number; inset: number }>('menu_box', { rows, right: right ?? null }).catch(() => none),
      ]);
      void openMenu?.close();
      openMenu = menu;
      const anchored = right !== undefined && box.width > 0;
      await menu.popup(new LogicalPosition(anchored ? Math.max(0, right - box.width) : x, anchored ? y + box.inset : y), getCurrentWindow());
    })();
    return true;
  },
  secureStore: {
    read: () => invoke<SavedServer | null>('read_device'),
    write: (device) => invoke('write_device', { device }),
  },
  passwords: {
    has: (board) => invoke<boolean>('has_password', { board }),
    read: (board) => invoke<string | null>('read_password', { board }),
    write: (board, password) => invoke('write_password', { board, password }),
  },
  copySecret: (password) => invoke('copy_password', { password }),
  print: () => void invoke('print_page'),
  copyFile: {
    onSaved(run) {
      const stop = getCurrentWindow().listen<boolean>('copy-saved', (event) => run(event.payload));
      return () => void stop.then((off) => off());
    },
    reveal: () => void invoke('reveal_copy'),
  },
  firstRun: () => invoke<{ url: string; code: string; host: boolean; canHost: boolean; error: string }>('first_run'),
  host: {
    start: () => invoke<{ url: string; code: string }>('host_start'),
    pair: () => invoke<{ url: string; code: string }>('host_pair'),
    wake: () => invoke<string>('host_wake'),
  },
  tray: {
    status: (text, ask) => void invoke('tray_status', { text, ask }),
    heard: () => void invoke('close_heard'),
    away: (told) => invoke('window_away', { told }),
  },
  deviceName: () => `App · ${{ mac: 'Mac', win: 'Windows', linux: 'Linux' }[os]}`,
  ready: (theme, choice) => void invoke('app_ready', { dark: theme === 'dark', choice: choice ?? null }),
  openSettings: (at) => void invoke('open_settings', { at }),
  restart: () => void invoke('restart'),
  theme: (choice) => void invoke('set_theme', { choice }),
  takeLink: () => invoke<string | null>('take_link'),
  // Only what is said to this window, or to all: a key sent to the settings is not for the board too.
  onCommand: (run) => void getCurrentWindow().listen<string>('menu', (event) => run(event.payload)),
  ...(os === 'mac'
    ? {
        laneBar: (state: LaneBar) => void invoke('lane_bar', { state }).catch(() => undefined),
        lifeBar: (state: { text: string; enabled: boolean }) => void invoke('life_bar', { state }).catch(() => undefined),
      }
    : {}),
  notify: (title, body) => void invoke('life_notify', { title, body }).catch(() => undefined),
  window: {
    minimize: () => void getCurrentWindow().minimize(),
    toggleMaximize: () => void getCurrentWindow().toggleMaximize(),
    close: () => void getCurrentWindow().close(),
    drag: () => void getCurrentWindow().startDragging(),
  },
  float: {
    on: (run) => void getCurrentWindow().listen<'open' | 'toggle'>('float', (event) => run(event.payload)),
    onBlur: (run) => void getCurrentWindow().onFocusChanged(({ payload }) => payload || run()),
    hide: (back) => invoke('float_hide', { back }),
    back: () => void invoke('float_back'),
    hit: (area) => void invoke('float_hit', { area }),
    target: () => invoke<{ front: boolean; tray: Area | null }>('float_target'),
    tell: (what) => void invoke('float_tell', { what }),
    split: os === 'win',
    systemTint: (window as { __boardiaSystemAcrylic?: boolean }).__boardiaSystemAcrylic === true,
    glass: (area, fade) => void invoke('float_glass', { area, fade: fade ?? null, dark: document.documentElement.dataset.theme === 'dark' }),
    line: (saved) => void invoke('float_line', { saved }),
    onLine: (run) => void getCurrentWindow().listen<FloatSaved>('line', (event) => run(event.payload)),
  },
  hotkey: {
    get: () => invoke<HotkeyState>('hotkey_get'),
    set: (keys) => invoke<HotkeyState>('hotkey_set', { keys }),
    onChange: (run) => void listen<HotkeyState>('hotkey', (event) => run(event.payload)),
  },
};
