import { diff3Merge } from 'node-diff3';

export type MergeResult = { ok: true; body: string } | { ok: false };

/** Three-way merge by lines. The same function runs on the server and on the clients. */
export function merge(base: string, mine: string, theirs: string): MergeResult {
  if (mine === theirs || base === theirs) return { ok: true, body: mine };
  if (base === mine) return { ok: true, body: theirs };
  const regions = diff3Merge(mine.split('\n'), base.split('\n'), theirs.split('\n'), { excludeFalseConflicts: true });
  const lines: string[] = [];
  for (const region of regions) {
    if (!region.ok) return { ok: false };
    lines.push(...region.ok);
  }
  return { ok: true, body: lines.join('\n') };
}

/** The same paragraph written by two at once. */
export interface Clash {
  /** First line of his part in the joined text, from zero, and how many lines it has. */
  line: number;
  count: number;
  base: string;
  mine: string;
  theirs: string;
}

/** Lines, with each paragraph and each block of code as one piece: half a paragraph is never swapped. */
export function pieces(body: string): string[] {
  const list: string[] = [];
  let fence: string | null = null;
  let open = false;
  for (const line of body.split('\n')) {
    const mark: string | undefined = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    const plain = !!line.trim() && !mark && !/^\s*([-*+]|\d+[.)]|#{1,6}|>|\|)(\s|$)/.test(line) && !/^\s*\|/.test(line);
    if (fence || (open && plain)) list[list.length - 1] += `\n${line}`;
    else list.push(line);
    if (fence) {
      if (mark?.startsWith(fence) && !line.trim().slice(mark.length)) fence = null;
      open = false;
    } else {
      fence = mark ?? null;
      open = !!line.trim() && !mark && !/^\s*(#{1,6}\s|\|)/.test(line);
    }
  }
  return list;
}
const words = (list: string[]) => list.some((line) => line.trim());
const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Joins what he wrote with what others wrote, and never fails. Where both changed the same paragraph, his stays and the
 * other one comes back as a clash. Text wins over deletion.
 */
export function mergeKeeping(base: string, mine: string, theirs: string): { body: string; clashes: Clash[] } {
  const clean = merge(base, mine, theirs);
  if (clean.ok) return { body: clean.body, clashes: [] };
  const out: string[] = [];
  const clashes: Clash[] = [];
  const height = () => out.reduce((n, piece) => n + piece.split('\n').length, 0);
  const solve = (a: string[], o: string[], b: string[]): void => {
    if (same(a, b) || same(o, b)) return void out.push(...a);
    if (same(a, o)) return void out.push(...b);
    // Two things added in the same place are two things.
    if (!words(o)) return void out.push(...a, ...(words(a) && words(b) && out.length + a.length > 0 && a.at(-1)!.trim() && b[0]!.trim() && o.length ? [''] : []), ...b);
    // Neighbours, one changed by each.
    if (a.length === o.length && b.length === o.length && o.length > 1) return o.forEach((piece, i) => solve([a[i]!], [piece], [b[i]!]));
    for (const [x, y, his] of [
      [a, b, true],
      [b, a, false],
    ] as const) {
      const rest = x.length - o.length;
      if (rest > 0 && same(x.slice(0, o.length), o)) return void out.push(...y, ...x.slice(o.length));
      if (rest > 0 && same(x.slice(rest), o)) return void out.push(...x.slice(0, rest), ...y);
      if (!words(x)) return void out.push(...(his ? b : a));
    }
    const line = height();
    out.push(...a);
    clashes.push({ line, count: height() - line, base: o.join('\n').trim(), mine: a.join('\n').trim(), theirs: b.join('\n').trim() });
  };
  for (const region of diff3Merge(pieces(mine), pieces(base), pieces(theirs), { excludeFalseConflicts: true })) {
    if (region.ok) out.push(...region.ok);
    else solve(region.conflict!.a, region.conflict!.o, region.conflict!.b);
  }
  return { body: out.join('\n'), clashes };
}
