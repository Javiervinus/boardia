import type { JiraItem, JiraState } from '@task-board/core';
import { days } from './words.ts';

type Category = JiraItem['category'];
export interface LaneColumn {
  name: string;
  category: Category;
}
export interface Lanes {
  columns: LaneColumn[];
  /** The column of a task, from 0. */
  at: (item: JiraItem) => number;
}

const ORDER: Category[] = ['todo', 'doing', 'done'];

/**
 * The columns of the board as Jira shows them, in its order. The first is to do and the last is done, unless every task
 * in it says otherwise. Without the board, one column per state that came, to do first and done last.
 */
export function laneColumns(jira: Pick<JiraState, 'sprints' | 'items' | 'column_names'>): Lanes {
  const named = jira.column_names ?? {};
  const names = [...jira.sprints.map((x) => named[x.id]), ...Object.values(named)].find((list) => list?.length);
  if (names) {
    const last = names.length - 1;
    const columns = names.map((name, i): LaneColumn => {
      const here = jira.items.filter((x) => x.column === i).map((x) => x.category);
      const by: Category = i === 0 ? 'todo' : i === last ? 'done' : 'doing';
      return { name, category: here.length && here.every((c) => c === here[0]) ? here[0]! : by };
    });
    const first = (category: Category) => {
      const i = columns.findIndex((c) => c.category === category);
      return i < 0 ? (category === 'todo' ? 0 : category === 'done' ? last : Math.min(1, last)) : i;
    };
    return { columns, at: (item) => (item.column !== null && item.column >= 0 && item.column <= last ? item.column : first(item.category)) };
  }
  const seen = new Map<string, Category>();
  for (const category of ORDER) for (const item of jira.items) if (item.category === category && !seen.has(item.status)) seen.set(item.status, category);
  const columns = [...seen].map(([name, category]) => ({ name, category }));
  return { columns, at: (item) => Math.max(0, columns.findIndex((c) => c.name === item.status)) };
}

/** Whole days in its column; today is 0. */
export const daysIn = (item: Pick<JiraItem, 'since'>): number => Math.max(0, days(item.since));
/** Grey, amber from three days, red from ten. */
export const ageClass = (n: number): '' | 'warn' | 'late' => (n >= 10 ? 'late' : n >= 3 ? 'warn' : '');

const TINTS = ['violet', 'green', 'blue', 'pink', 'ochre', 'red'] as const;
export type Tint = (typeof TINTS)[number];
/** Each person, with the colour it took. It lasts while the app is open, so nobody changes colour on the way. */
const people = new Map<string, Tint>();
const seen = new WeakSet<object>();
const take = (name: string): Tint => {
  let tint = people.get(name);
  if (!tint) people.set(name, (tint = TINTS[people.size % TINTS.length]!));
  return tint;
};
/**
 * The colour of a person among the people of the board: in the order they appear, each takes the next one, so two
 * people never share one while there are colours left. The people of the sprint come first, in the order of its tasks;
 * whoever only writes a comment takes the next one when it is shown.
 */
export const tintOf = (name: string, jira?: Pick<JiraState, 'items'> | null): Tint => {
  if (jira && !seen.has(jira)) {
    seen.add(jira);
    for (const x of jira.items) if (x.assignee && !x.mine) take(x.assignee);
  }
  return take(name);
};
