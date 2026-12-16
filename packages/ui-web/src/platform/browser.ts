import type { Platform, SavedServer } from './index.ts';

const KEY = 'task-board.device';
const agent = navigator.userAgent;
export const os: Platform['os'] = /Mac|iPhone|iPad/.test(agent) ? 'mac' : /Windows/.test(agent) ? 'win' : 'linux';
const nothing = () => {};

export const saveFile = (url: string, name: string): void => Object.assign(document.createElement('a'), { href: url, download: name }).click();

export const browser: Platform = {
  app: false,
  os,
  readClipboardImage: async () => null,
  async copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Without a secure address the clipboard API does not exist.
      const area = Object.assign(document.createElement('textarea'), { value: text });
      area.style.cssText = 'position:fixed;opacity:0';
      document.body.append(area);
      area.select();
      document.execCommand('copy');
      area.remove();
    }
  },
  openExternal: (url) => void window.open(url, '_blank', 'noopener,noreferrer'),
  saveFile,
  openFile: null,
  openerOf: async () => null,
  popupMenu: () => false,
  secureStore: {
    async read() {
      const saved = localStorage.getItem(KEY);
      return saved ? ({ ...JSON.parse(saved), url: location.origin } as SavedServer) : null;
    },
    async write(value) {
      if (value) localStorage.setItem(KEY, JSON.stringify({ token: value.token }));
      else localStorage.removeItem(KEY);
    },
  },
  passwords: null,
  copySecret: (text) => browser.copyText(text),
  print: () => window.print(),
  copyFile: null,
  async firstRun() {
    const mark = new URLSearchParams(location.hash.slice(1));
    const [code, key, instance] = [mark.get('code') ?? '', mark.get('key') ?? '', mark.get('i') ?? ''];
    // Out of the address bar and of the history at once.
    if (code || key) history.replaceState(null, '', location.pathname);
    return { url: location.origin, code, key, instance };
  },
  host: null,
  tray: null,
  deviceName: () => `${/Edg\//.test(agent) ? 'Edge' : /Firefox/.test(agent) ? 'Firefox' : /Chrome/.test(agent) ? 'Chrome' : 'Safari'} · ${/iPhone/.test(agent) ? 'iPhone' : { mac: 'Mac', win: 'Windows', linux: 'Linux' }[os]}`,
  ready: nothing,
  openSettings: null,
  restart: () => location.reload(),
  theme: nothing,
  onCommand: nothing,
  window: { minimize: nothing, toggleMaximize: nothing, close: nothing, drag: nothing },
  float: null,
  hotkey: null,
};
