import type { Input, SearchMiss } from '@task-board/core';
import { and, desc, eq, gt, lt } from 'drizzle-orm';
import type { Ctx } from './context.ts';
import * as s from './schema.ts';

/** How long a search that found nothing is kept. */
export const MISS_DAYS = 14;
/** The same text from the same place again within this time is the same search, typed more slowly. */
const AGAIN_MS = 10 * 60_000;

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

export function pruneSearchMisses(c: Ctx): void {
  c.db.delete(s.searchMisses).where(lt(s.searchMisses.at, ago(MISS_DAYS * 86_400_000))).run();
}

/** Notes a search that found nothing: the text, the time and whether it came from the app or from the command. */
export function addSearchMiss(c: Ctx, input: Input<'searchMiss'>): { ok: true } {
  pruneSearchMisses(c);
  const text = input.text.replace(/\s+/g, ' ').trim();
  if (!text) return { ok: true };
  const again = c.db
    .select({ id: s.searchMisses.id })
    .from(s.searchMisses)
    .where(and(eq(s.searchMisses.text, text), eq(s.searchMisses.origin, input.from), gt(s.searchMisses.at, ago(AGAIN_MS))))
    .get();
  if (!again) c.db.insert(s.searchMisses).values({ text, origin: input.from, at: new Date().toISOString() }).run();
  return { ok: true };
}

/** The searches of the last two weeks that found nothing, the newest first. */
export function searchMisses(c: Ctx): SearchMiss[] {
  return c.db
    .select({ text: s.searchMisses.text, from: s.searchMisses.origin, at: s.searchMisses.at })
    .from(s.searchMisses)
    .where(gt(s.searchMisses.at, ago(MISS_DAYS * 86_400_000)))
    .orderBy(desc(s.searchMisses.at), desc(s.searchMisses.id))
    .all();
}
