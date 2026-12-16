import { browser } from './browser.ts';
import { tauri } from './tauri.ts';

/** A list of choices drawn by the system when there is one. */
export interface MenuEntry {
  name: string;
  on?: boolean;
  disabled?: boolean;
  hint?: string;
  run?: () => void;
  items?: MenuEntry[];
  /** Only in our own menus: a small line under the name, the arrow that says it opens elsewhere, the name read aloud. */
  note?: string;
  out?: boolean;
  label?: string;
  /** Only in our own menus: the first choice asks again, in red, with these words; the second runs it. */
  sure?: string;
}
export type MenuItems = (MenuEntry | null)[];

export interface LaneBar {
  full: string;
  top: string;
  isFull: boolean;
  isTop: boolean;
  canFull: boolean;
  canTop: boolean;
}

/** A place in the window of the box, in its points. */
export interface Area {
  x: number;
  y: number;
  w: number;
  h: number;
}
/** The shortcut that opens the box, as the app writes it (`ctrl+alt+KeyN`), and whether another app has it. */
export interface HotkeyState {
  keys: string;
  taken: boolean;
}

/** A task saved from the box over the other apps, as its confirmation shows it. */
export interface FloatSaved {
  text: string;
  /** «Ver» opens it in the board. Not when it waits on this computer. */
  see?: string;
  /** The row it went to, which grows when the board is in front. */
  project?: string;
}

/** Round 7: the box over the other apps lives in a window of its own, hidden until the shortcut. */
export interface FloatWindow {
  /**
   * Windows: the window is the box, of its size, with the system's acrylic, and the confirmation shows in a second
   * window over the screen. Elsewhere one window covers the screen and holds both.
   */
  split: boolean;
  /** Windows 11: the acrylic behind the box is the system's, with its own tint, so the page adds less of its own. */
  systemTint?: boolean;
  /** `open`: the shortcut or the icon by the clock; `toggle`: the shortcut again while the box is the window in use. */
  on(run: (what: 'open' | 'toggle') => void): void;
  /** Another app took the focus. */
  onBlur(run: () => void): void;
  /** Nothing left to show. `back`: closed without saving, the focus goes back to the app he was in. */
  hide(back: boolean): Promise<void>;
  /** The box closed and the confirmation stays: the focus goes back already. */
  back(): void;
  /** Only `area` takes the pointer; elsewhere it goes through to the apps below. Null: the whole window takes it. */
  hit(area: Area | null): void;
  /** Whether the board was in front when the box opened, and where the icon by the clock is. */
  target(): Promise<{ front: boolean; tray: Area | null }>;
  /** The board shows it (`see:<id>`), or grows the row that got it (`bump:<project>`). */
  tell(what: string): void;
  /**
   * The material of the system behind the box, at `area` (its final place, in the window's points). With `fade` it
   * appears in that many milliseconds, or goes when `area` is null; without, it only follows the box. On Windows the
   * window takes the box's height and shows.
   */
  glass(area: Area | null, fade?: number): void;
  /** Windows: the box is gone, the confirmation shows in its own window. */
  line(saved: FloatSaved): void;
  /** In the window of the confirmation: one to show. */
  onLine(run: (saved: FloatSaved) => void): void;
}

export interface SavedServer {
  url: string;
  token: string;
}

/** Everything that depends on the system. The rest of the app does not know where it runs. */
export interface Platform {
  readonly app: boolean;
  readonly os: 'mac' | 'win' | 'linux';
  /** Null when the paste event already brings the picture, as in a browser. */
  readClipboardImage(): Promise<File | null>;
  copyText(text: string): Promise<void>;
  openExternal(url: string): void;
  /** The file goes to the downloads of this device. */
  saveFile(url: string, name: string): void;
  /** Opens it with the program the system has for it. Null in a browser. */
  openFile: ((url: string, name: string) => void) | null;
  /** The name of that program. */
  openerOf(name: string): Promise<string | null>;
  /**
   * Returns false when the app must draw the menu itself. It opens at `x`, `y` (the pointer, or under a button);
   * with `right` its right edge goes there, where the system can say its width first.
   */
  popupMenu(items: MenuItems, at: { x: number; y: number; right?: number | undefined }): boolean;
  /** The key of this device. */
  secureStore: {
    read(): Promise<SavedServer | null>;
    write(value: SavedServer | null): Promise<void>;
  };
  /** The password of the copies of each board, in the keychain. Null in a browser, which has nowhere safe to keep it. */
  passwords: {
    has(board: string): Promise<boolean>;
    read(board: string): Promise<string | null>;
    write(board: string, text: string): Promise<void>;
  } | null;
  /** Copies it without leaving it in the history of the clipboard, where the system allows it. */
  copySecret(text: string): Promise<void>;
  print(): void;
  /** The file with the whole board: whether it arrived, and its folder. Null in a browser, which shows it by itself. */
  copyFile: { onSaved(run: (ok: boolean) => void): () => void; reveal(): void } | null;
  /**
   * The address this copy offers the first time, and a code if it came with one. `host`: this computer keeps the board; `canHost`: it could.
   * `key` and `instance`: a browser that followed the board here brings its key, for that board only.
   */
  firstRun(): Promise<{ url: string; code: string; host?: boolean; canHost?: boolean; error?: string; key?: string; instance?: string }>;
  /** The board of this computer, kept by the app. Null in a browser. `start` makes it the first time; `pair` gives a new code for it. */
  /** `wake`: starts the board of this computer again, with the same address. */
  host: { start(): Promise<{ url: string; code: string }>; pair(): Promise<{ url: string; code: string }>; wake(): Promise<string> } | null;
  /**
   * The icon by the clock, on the computer that keeps the board. Null in a browser.
   * `status`: the line of its menu, and who would stop seeing the board if he quits (empty: nobody, and quitting does not ask).
   * `heard`: the page is telling him, the first time he closes the window, that the board stays on. `away`: the window goes; `told` saves that he knows.
   */
  tray: { status(text: string, ask: string): void; heard(): void; away(told: boolean): Promise<void> } | null;
  deviceName(): string;
  /** The first frame is drawn: the window can be seen. `choice`: the look chosen in the app, for what the system draws (its menus). */
  ready(theme: 'light' | 'dark', choice?: 'system' | 'light' | 'dark'): void;
  /** The settings have their own window. Null in a browser, where they float over the board. */
  openSettings: ((at: string) => void) | null;
  /** The address of the server changed: the window of the board starts again. */
  restart(): void;
  /** The other windows paint themselves the same. */
  theme(choice: string): void;
  /** The `tablero://` link that opened the app, once. Only in the app. */
  takeLink?: () => Promise<string | null>;
  /** Commands that come from the menu bar of the system. */
  onCommand(run: (command: string) => void): void;
  /** The two checks of Jira in the menu bar: its words, its marks and when they do something. Only where the system has that bar. */
  laneBar?: (state: LaneBar) => void;
  /** «Ocultar Vida» in the menu bar: its words and whether it can be used. Only where the system has that bar. */
  lifeBar?: (state: { text: string; enabled: boolean }) => void;
  /** A notification of the system, with the name and icon of the app. Without it, the browser's, only if it was already allowed. */
  notify?: (title: string, body: string) => void;
  window: { minimize(): void; toggleMaximize(): void; close(): void; drag(): void };
  /** The window of the box, seen from inside it. Null in a browser. */
  float: FloatWindow | null;
  /** The shortcut of this computer. `set` asks the system first: if another app has it, the one before stays. Null in a browser. */
  hotkey: { get(): Promise<HotkeyState>; set(keys: string): Promise<HotkeyState>; onChange(run: (state: HotkeyState) => void): void } | null;
}

export const platform: Platform = '__TAURI_INTERNALS__' in window ? tauri : browser;
