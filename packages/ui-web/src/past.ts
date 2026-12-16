import { parseMarkdown, pieces, type ActorRef, type BoardEvent, type Comment, type CommitSignal, type DocumentVersion, type StatusCategory, type Task } from '@task-board/core';
import type { Root } from 'mdast';
import { diffTree } from './diff.ts';
import type { IconName } from './icons.tsx';
import { s } from './strings/index.ts';
import { dateOf, days } from './words.ts';

/** A saved text, and what it changed from the one before. */
export interface Version {
  id: string;
  number: number;
  author: ActorRef;
  at: string;
  body: string;
  before: string | null;
  /** It is a return to this older one. */
  back: string | null;
}

/** Newest first. */
export function versionsOf(list: DocumentVersion[]): Version[] {
  const saved = list.filter((v) => v.state === 'saved');
  return saved.map((v, i) => {
    const older = saved.slice(i + 1);
    const twin = older.length > 1 && v.body?.trim() ? older.slice(1).find((x) => x.body === v.body) : undefined;
    return { id: v.id, number: v.number!, author: v.author, at: v.created_at, body: v.body ?? '', before: older[0]?.body ?? null, back: twin?.created_at ?? null };
  });
}

/** How many parts came and went. Moving one counts as none. */
export function parts(before: string, after: string): { kind: 'added' | 'removed' | 'changed'; n: number } {
  const count = (body: string) => {
    const all = new Map<string, number>();
    for (const piece of pieces(body)) if (/[\p{L}\p{N}]/u.test(piece)) all.set(piece.trim(), (all.get(piece.trim()) ?? 0) + 1);
    return all;
  };
  const [a, b] = [count(before), count(after)];
  const extra = (x: Map<string, number>, y: Map<string, number>) => [...x].reduce((n, [piece, times]) => n + Math.max(0, times - (y.get(piece) ?? 0)), 0);
  const [added, removed] = [extra(b, a), extra(a, b)];
  return { kind: !removed && added ? 'added' : !added && removed ? 'removed' : 'changed', n: Math.max(added, removed) };
}

export function whatOf(v: Version, me: string | undefined): string {
  const you = v.author.id === me;
  if (v.before === null) return s.past.made(you);
  if (v.back) return s.past.back(you, s.date.of(days(v.back), dateOf(v.back)));
  const { kind, n } = parts(v.before, v.body);
  return s.past.parts(you, kind, n);
}

const trees = new WeakMap<Version, Root>();
/** The text as it was then, with what changed in it marked. */
export function treeOf(v: Version): Root {
  const known = trees.get(v);
  if (known) return known;
  const now = parseMarkdown(v.body);
  const tree = v.before === null ? now : diffTree(parseMarkdown(v.before), now);
  trees.set(v, tree);
  return tree;
}

/** One line of the history of a task. */
export interface Line {
  id: string;
  at: string;
  who: string;
  icon: IconName;
  what: string;
  note?: string | undefined;
  /** A change of text can be opened. */
  text?: Version;
}

interface Facts {
  task: Task;
  events: BoardEvent[];
  versions: Version[];
  comments: Comment[];
  commits: CommitSignal[];
  titles: (id: string) => string | undefined;
  states: (category: StatusCategory) => string;
  me: string | undefined;
}

/** People, agents and integrations in one list, newest first. */
export function linesOf({ task, events, versions, comments, commits, titles, states, me }: Facts): Line[] {
  const L = s.past.log;
  const by = (a: ActorRef) => ({ who: a.id === me ? s.app.you : a.name, icon: (a.kind === 'person' ? 'user' : a.kind === 'agent' ? 'agent' : 'lock') as IconName });
  const says = (e: BoardEvent): { what: string; note?: string | undefined } | null => {
    const you = e.actor.id === me;
    const c = e.changes;
    const own = e.task_id === task.id;
    if (e.entity_type === 'comment') {
      const said = own && e.op === 'created' && comments.find((x) => x.id === e.entity_id);
      return said ? { what: L.note(you, said.body.includes('attachment:')) } : null;
    }
    if (e.entity_type !== 'task') return null;
    const title = own ? null : (titles(e.task_id!) ?? String(c.title?.[1] ?? ''));
    if (title === '') return null;
    if (e.op === 'created') return { what: title === null ? L.made(you) : L.sub(you, title) };
    const state = c.status?.[1] as StatusCategory | undefined;
    if (e.op === 'moved' && state) return { what: state === 'done' ? L.done(you, title) : state === 'canceled' ? L.canceled(you, title) : L.moved(you, title, states(state)) };
    if (!own) return null;
    if (e.op === 'noted') return c.note?.[1] ? { what: L.left(you), note: String(c.note[1]) } : null;
    if (e.op === 'blocked' || e.op === 'unblocked') return { what: L.blocked(you, e.op === 'blocked') };
    if (e.op === 'archived' || e.op === 'restored') return { what: L.archived(you, e.op === 'archived') };
    if (e.op === 'converted') return c.parent?.[1] ? null : { what: L.converted(you) };
    if (e.op === 'project_changed') return { what: L.project(you) };
    if (c.for_launch) return { what: L.launch(you, !!c.for_launch[1]) };
    if (c.title) return { what: L.title(you), note: String(c.title[1]) };
    if (c.due_date) return { what: L.due(you, !!c.due_date[1]) };
    return c.labels ? { what: L.labels(you) } : null;
  };
  const list: Line[] = events.flatMap((e) => {
    const said = says(e);
    return said ? [{ id: e.id, at: e.at, ...by(e.actor), ...said }] : [];
  });
  // Typing a title is one change, however many times it was saved.
  const once = list.filter((line, i) => !(i && list[i - 1]!.what === line.what && list[i - 1]!.who === line.who && Date.parse(list[i - 1]!.at) - Date.parse(line.at) < 10 * 60_000 && [L.title(true), L.title(false), L.left(true), L.left(false), L.labels(true), L.labels(false)].includes(line.what)));
  for (const v of versions) if (v.before !== null) once.push({ id: v.id, at: v.at, ...by(v.author), what: (v.back ? L.textBack : L.text)(v.author.id === me), text: v });
  const daily = Map.groupBy(commits, (c) => dateOf(c.at).toDateString());
  for (const [day, all] of daily) {
    const last = all.reduce((a, b) => (a.at > b.at ? a : b));
    once.push({ id: day, at: new Date(last.at).toISOString(), who: s.past.git, icon: 'code', what: L.commits(all.length), note: last.title });
  }
  return once.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}
