import { v7, validate, version } from 'uuid';

export const newId = (): string => v7();
export const isId = (value: string): boolean => validate(value) && version(value) === 7;

export const TASK_KEY = /^[A-Z][A-Z0-9]{1,9}-[1-9]\d*$/;
export const PROJECT_KEY = /^[A-Z][A-Z0-9]{1,9}$/;

const SMALL_WORDS = new Set('el la los las lo de del y e por para un una mi mis con en the of my'.split(' '));

/** The code of a project comes from the first word of its name that says something. A taken one gets a number. */
export function projectKeyFor(name: string, taken: (key: string) => boolean): string {
  const words = name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter((word) => /^[a-z]/.test(word));
  const word = words.find((one) => one.length > 1 && !SMALL_WORDS.has(one)) ?? words.join('');
  const base = (word.length > 1 ? word : 'proy').toUpperCase().slice(0, 9);
  for (let n = 1; ; n++) {
    const key = n === 1 ? base : base.slice(0, 10 - String(n).length) + n;
    if (!taken(key)) return key;
  }
}

/** Where the tasks of a project are made. */
export const ORIGINS = { local: '', jira: 'Jira' } as const;
export type Origin = keyof typeof ORIGINS;

/** Task keys written in free text, such as a commit message. */
export function keysIn(text: string): string[] {
  return [...new Set(text.match(/(?<![A-Za-z0-9-])[A-Z][A-Z0-9]{1,9}-[1-9]\d*(?![A-Za-z0-9])/g) ?? [])];
}
