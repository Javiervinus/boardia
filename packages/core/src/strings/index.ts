import { es } from './es.ts';

export type MessageKey = keyof typeof es;
export type MessageParams = Record<string, string | number>;

const catalogs: Record<string, Partial<Record<MessageKey, string>>> = { es };
let current: string = 'es';

export function setLocale(locale: string): void {
  if (catalogs[locale]) current = locale;
}

export function t(key: MessageKey, params: MessageParams = {}): string {
  const template = catalogs[current]?.[key] ?? es[key];
  return template.replace(/\{(\w+)\}/g, (_, name: string) => String(params[name] ?? ''));
}

/** Picks the `.one` or `.many` form of a message. */
export function tn(key: string, n: number, params: MessageParams = {}): string {
  return t(`${key}.${n === 1 ? 'one' : 'many'}` as MessageKey, { n, ...params });
}
