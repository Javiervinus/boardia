import { platform } from './platform/index.ts';
import { S, update } from './store.ts';

export const TABS = ['devices', 'links', 'copies', 'move', 'disk'] as const;
export type SettingsTab = (typeof TABS)[number];

/** Opens the settings in one of their tabs. `look` marks for a moment the row he came to change; `pair` and `now` start a code and a copy. */
export function openSettings(tab?: SettingsTab, look?: string): void {
  if (platform.openSettings) platform.openSettings(look ? `${tab}:${look}` : (tab ?? ''));
  else update(() => (S.settings = { tab: tab ?? 'devices', look }));
}

/** In a window of their own, the settings are told where to go with `tab` or `tab:row`. */
export function showTab(at: string): void {
  const [tab, look] = at.split(':');
  update(() => (S.settings = { tab: TABS.find((x) => x === tab) ?? 'devices', look }));
}
