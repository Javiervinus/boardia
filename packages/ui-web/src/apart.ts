import type { HomeChange, HomeCompare, HomeSide } from '@task-board/core';
import { s } from './strings/index.ts';
import { atTime } from './words.ts';

/** Who wrote on one side, leaving out the commits of the collector, which are never a question. */
export function whoWrote(side: HomeSide): { n: number; agents: string[]; me: boolean } {
  const agents = [...new Set(side.items.filter((x) => x.who === 'agent' || x.who === 'integration').map((x) => x.actor.name))];
  return { n: side.total - side.repeatable, agents, me: side.by.person > 0 };
}

/** What the old home has that this one does not, in one sentence. `one`: how a single change reads. */
export function apartSay(apart: HomeCompare, old: string, one?: string): string {
  if (!apart.there) return s.move.apartQuiet(old);
  const { n, agents, me } = whoWrote(apart.there);
  return s.move.apartSay(old, n, agents, me, one);
}

const kindOf = (x: HomeChange): 'made' | 'noted' | 'archived' | 'changed' => (x.entity_type === 'comment' ? 'noted' : x.op === 'created' ? 'made' : x.op === 'archived' ? 'archived' : 'changed');

/** The newest change of one side, and how many more. */
export function sideSay(side: HomeSide): string {
  const items = side.items.filter((x) => !x.repeatable);
  const first = items[0];
  if (!first) return s.move.nothing;
  const text = s.move.change(first.who === 'person' ? null : first.actor.name, kindOf(first), first.title);
  const rest = side.total - side.repeatable - 1;
  return rest > 0 ? text + s.move.more(rest) : `${text}, ${atTime(first.at)}`;
}
