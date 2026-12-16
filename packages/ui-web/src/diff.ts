import type { Nodes, Parents, PhrasingContent, Root } from 'mdast';

/** What changed between two texts: for the marks over an open page, the box of a clash and the history. */
export type Kind = 'same' | 'ins' | 'del';
export interface Run<T> {
  kind: Kind;
  items: T[];
}

/** Longest common part, as pairs of indexes. */
function common<T>(a: T[], b: T[], eq: (x: T, y: T) => boolean): [number, number][] {
  let start = 0;
  let endA = a.length;
  let endB = b.length;
  while (start < endA && start < endB && eq(a[start]!, b[start]!)) start++;
  while (endA > start && endB > start && eq(a[endA - 1]!, b[endB - 1]!)) endA--, endB--;
  const found: [number, number][] = [];
  for (let i = 0; i < start; i++) found.push([i, i]);
  const n = endA - start;
  const m = endB - start;
  // Two long texts with nothing in common: not worth the wait.
  if (n && m && n * m < 6_000_000) {
    const width = m + 1;
    const best = new Uint16Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) best[i * width + j] = eq(a[start + i]!, b[start + j]!) ? best[(i + 1) * width + j + 1]! + 1 : Math.max(best[(i + 1) * width + j]!, best[i * width + j + 1]!);
    for (let i = 0, j = 0; i < n && j < m; ) {
      if (eq(a[start + i]!, b[start + j]!)) found.push([start + i++, start + j++]);
      else if (best[(i + 1) * width + j]! >= best[i * width + j + 1]!) i++;
      else j++;
    }
  }
  for (let i = 0; endA + i < a.length; i++) found.push([endA + i, endB + i]);
  return found;
}

/** What goes and what comes, in order. A short lone word between two changes is part of the change. */
export function runsOf<T>(a: T[], b: T[], eq: (x: T, y: T) => boolean, text: (x: T) => string): Run<T>[] {
  const raw: { a: T[]; b: T[]; same: boolean }[] = [];
  let i = 0;
  let j = 0;
  for (const [x, y] of [...common(a, b, eq), [a.length, b.length] as [number, number]]) {
    if (x > i || y > j) raw.push({ a: a.slice(i, x), b: b.slice(j, y), same: false });
    if (x < a.length) {
      const last = raw.at(-1);
      if (last?.same) last.a.push(a[x]!), last.b.push(b[y]!);
      else raw.push({ a: [a[x]!], b: [b[y]!], same: true });
    }
    i = x + 1;
    j = y + 1;
  }
  const joined: typeof raw = [];
  raw.forEach((part, n) => {
    const last = joined.at(-1);
    const lone = part.same && n > 0 && n < raw.length - 1 && part.a.map(text).join('').trim().length <= 3;
    if (last && !last.same && (lone || !part.same)) last.a.push(...part.a), last.b.push(...part.b);
    else joined.push({ ...part, same: part.same && !lone });
  });
  return joined.flatMap((part): Run<T>[] => (part.same ? [{ kind: 'same', items: part.b }] : [...(part.a.length ? [{ kind: 'del' as const, items: part.a }] : []), ...(part.b.length ? [{ kind: 'ins' as const, items: part.b }] : [])]));
}

const split = (text: string): string[] => text.match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) ?? [];
export const runs = (a: string, b: string) => runsOf(split(a), split(b), (x, y) => x === y, (x) => x).map((run) => ({ kind: run.kind, text: run.items.join('') }));

function alike(a: string, b: string): number {
  const words = (text: string) => split(text).filter((word) => word.trim());
  const [x, y] = [words(a), words(b)];
  const size = (list: string[]) => list.reduce((n, word) => n + word.length, 0);
  const total = size(x) + size(y);
  return total ? (2 * size(common(x, y, (p, q) => p === q).map(([i]) => x[i]!))) / total : 1;
}

/** Which piece became which. Both lists stay in order and what is gone stays where it was. */
export function align<T>(a: T[], b: T[], key: (x: T) => string, text: (x: T) => string, fits: (x: T, y: T) => boolean): { a?: T; b?: T; same: boolean }[] {
  const out: { a?: T; b?: T; same: boolean }[] = [];
  const keysA = a.map(key);
  const keysB = b.map(key);
  let i = 0;
  let j = 0;
  const order = (n: number) => Array.from({ length: n }, (_, k) => k);
  for (const [x, y] of [...common(order(a.length), order(b.length), (p, q) => keysA[p] === keysB[q]), [a.length, b.length] as [number, number]]) {
    for (; j < y; j++) {
      let match = -1;
      for (let k = i; k < x && match < 0; k++) if (fits(a[k]!, b[j]!) && ((x - i === 1 && y - j === 1 && !text(a[k]!).trim()) || alike(text(a[k]!), text(b[j]!)) >= 0.34)) match = k;
      if (match < 0) {
        out.push({ b: b[j]!, same: false });
        continue;
      }
      for (; i < match; i++) out.push({ a: a[i]!, same: false });
      out.push({ a: a[i++]!, b: b[j]!, same: false });
    }
    for (; i < x; i++) out.push({ a: a[i]!, same: false });
    if (x < a.length) out.push({ a: a[x]!, b: b[y]!, same: true });
    i = x + 1;
    j = y + 1;
  }
  return out;
}

/** Pieces of a text with their changes. They only live in what is drawn. */
export interface Changed {
  type: 'changed';
  kind: 'ins' | 'del';
  children: PhrasingContent[];
}
export interface CodeRuns {
  type: 'codeRuns';
  runs: { kind: Kind; text: string }[];
}

const bare = (node: Nodes): string => JSON.stringify(node, (name, value: unknown) => (name === 'position' || name === 'data' ? undefined : value));
export const plain = (node: Nodes): string => ('value' in node ? node.value : 'children' in node ? (node.children as Nodes[]).map(plain).join(node.type === 'paragraph' || node.type === 'heading' ? '' : ' ') : node.type === 'image' ? `${node.alt ?? ''} ${node.url}` : '');

interface Token {
  text: string;
  leaf: PhrasingContent | null;
  around: Parents[];
  key: string;
}
function tokens(nodes: PhrasingContent[], around: Parents[] = [], key = ''): Token[] {
  return nodes.flatMap((node): Token[] => {
    if (node.type === 'text') return split(node.value).map((text) => ({ text, leaf: null, around, key: `${key}|${text}` }));
    if ('children' in node) return tokens(node.children as PhrasingContent[], [...around, node], `${key}/${node.type}${'url' in node ? node.url : ''}`);
    return [{ text: plain(node), leaf: node, around, key: `${key}|${bare(node)}` }];
  });
}
function inline(list: Token[], depth = 0): PhrasingContent[] {
  const out: PhrasingContent[] = [];
  for (let i = 0; i < list.length; ) {
    const { around, leaf, text } = list[i]!;
    const wrap = around[depth];
    if (wrap) {
      let end = i + 1;
      while (end < list.length && list[end]!.around[depth] === wrap) end++;
      out.push({ ...wrap, children: inline(list.slice(i, end), depth + 1) } as PhrasingContent);
      i = end;
      continue;
    }
    const last = out.at(-1);
    if (leaf) out.push(leaf);
    else if (last?.type === 'text') last.value += text;
    else out.push({ type: 'text', value: text });
    i++;
  }
  return out;
}

const PHRASING = new Set(['paragraph', 'heading', 'tableCell']);
/** A whole piece that came or went. */
function whole(node: Nodes, kind: 'ins' | 'del'): Nodes {
  if (PHRASING.has(node.type)) return { ...node, children: (node as Parents).children.length ? [{ type: 'changed', kind, children: (node as Parents).children }] : [] } as unknown as Nodes;
  if (node.type === 'code') return { type: 'codeRuns', runs: [{ kind, text: node.value }] } as unknown as Nodes;
  if ('children' in node) return { ...node, children: (node.children as Nodes[]).map((child) => whole(child, kind)) } as Nodes;
  return node;
}

function join(a: Nodes, b: Nodes): Nodes {
  if (bare(a) === bare(b)) return b;
  if (PHRASING.has(b.type)) {
    const parts = runsOf(tokens((a as Parents).children as PhrasingContent[]), tokens((b as Parents).children as PhrasingContent[]), (x, y) => x.key === y.key, (x) => x.text);
    return { ...b, children: parts.flatMap((part): unknown[] => (part.kind === 'same' ? inline(part.items) : [{ type: 'changed', kind: part.kind, children: inline(part.items) }])) } as unknown as Nodes;
  }
  if (b.type === 'code' && a.type === 'code') return { type: 'codeRuns', runs: runs(a.value, b.value) } as unknown as Nodes;
  if (b.type === 'listItem' && a.type === 'listItem' && a.checked !== b.checked && plain(a) === plain(b)) return whole(b, 'ins');
  if (!('children' in b) || !('children' in a)) return b;
  if (b.type === 'tableRow' && a.children.length === b.children.length) return { ...b, children: b.children.map((cell, i) => join((a as typeof b).children[i]!, cell)) } as Nodes;
  return { ...b, children: between(a.children as Nodes[], b.children as Nodes[]) } as Nodes;
}
const between = (a: Nodes[], b: Nodes[]): Nodes[] => align(a, b, bare, plain, (x, y) => x.type === y.type).map(({ a: x, b: y, same }) => (same ? y! : x && y ? join(x, y) : y ? whole(y, 'ins') : whole(x!, 'del')));

/** The newer text, with what was there before still in its place. */
export const diffTree = (before: Root, after: Root): Root => ({ ...after, children: between(before.children as Nodes[], after.children as Nodes[]) as Root['children'] });
