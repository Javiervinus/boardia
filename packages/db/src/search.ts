import { field, isOpen, keysIn, near, parseQuery, passes, rank, slips, stem, tasksOnly, wordIn, type Filterable, type FindField, type FindFilters, type JiraState, type SearchHit, type StatusCategory } from '@task-board/core';
import { sql } from 'drizzle-orm';
import { Ctx } from './context.ts';
import { floorOf, nearest, type Floor } from './meaning.ts';
import { formerNames } from './projects.ts';
import { findTask } from './tasks-read.ts';

export interface IndexEntry {
  type: Exclude<SearchHit['type'], 'jira'>;
  id: string;
  projectId: string | null;
  taskId?: string | null;
  title: string;
  body?: string;
}

export function index(c: Ctx, entry: IndexEntry): void {
  unindex(c, entry.type, entry.id);
  c.db.run(
    sql`INSERT INTO search_index (entity_type, entity_id, project_id, task_id, title, body)
        VALUES (${entry.type}, ${entry.id}, ${entry.projectId}, ${entry.taskId ?? null}, ${entry.title}, ${entry.body ?? ''})`,
  );
}

export function unindex(c: Ctx, type: IndexEntry['type'], id: string): void {
  c.db.run(sql`DELETE FROM search_index WHERE entity_type = ${type} AND entity_id = ${id}`);
}

/** Something that can be found: a task here or in Jira, a project, or what only the text index keeps (pages, comments, files). */
interface Found {
  type: SearchHit['type'];
  id: string;
  project_id: string;
  project_key: string | null;
  task_key: string | null;
  title: string;
  /** The first is its title. */
  fields: FindField[];
  /** Shown as the excerpt when the words are there and not all in the title. */
  notes: (string | null)[];
  task?: Filterable & { at: string };
}

interface Indexed {
  type: IndexEntry['type'];
  id: string;
  project_id: string;
  task_id: string | null;
  title: string;
  excerpt: string;
}

const readable = (c: Ctx) => JSON.stringify(c.readable);

function projectsOf(c: Ctx) {
  const rows = c.db.all<{ id: string; key: string; name: string; note: string | null }>(sql`
    SELECT id, key, name, resume_note AS note FROM projects
    WHERE archived_at IS NULL AND space_id IN (SELECT value FROM json_each(${readable(c)}))`);
  const aliases = c.db.all<{ id: string; key: string }>(sql`SELECT project_id AS id, key FROM project_key_aliases`);
  return rows.map((p) => ({ ...p, former: [...formerNames(c, p.id), ...aliases.flatMap((a) => (a.id === p.id ? [a.key] : []))] }));
}

function tasksOf(c: Ctx) {
  return c.db.all<{ id: string; key: string; title: string; project_id: string; parent_id: string | null; note: string | null; reason: string | null; blocked_at: string | null; for_launch: number; closed_at: string | null; updated_at: string; category: StatusCategory; former: string | null; labels: string | null; moving: number }>(sql`
    SELECT k.id, k.key, k.title, k.project_id, k.parent_id, k.resume_note AS note, k.blocked_reason AS reason, k.blocked_at, k.for_launch, k.closed_at, k.updated_at, st.category,
      EXISTS (SELECT 1 FROM tasks s JOIN statuses ss ON ss.id = s.status_id WHERE s.parent_id = k.id AND s.archived_at IS NULL AND ss.category IN ('doing', 'done')) AS moving,
      (SELECT group_concat(a.key, ' ') FROM task_key_aliases a WHERE a.task_id = k.id) AS former,
      (SELECT group_concat(l.name, ' ') FROM task_labels tl JOIN labels l ON l.id = tl.label_id WHERE tl.task_id = k.id) AS labels
    FROM tasks k
    JOIN projects p ON p.id = k.project_id
    JOIN statuses st ON st.id = k.status_id
    WHERE k.archived_at IS NULL AND p.archived_at IS NULL
      AND p.space_id IN (SELECT value FROM json_each(${readable(c)}))`);
}

const vocabulary = (c: Ctx) => c.db.run(sql`CREATE VIRTUAL TABLE IF NOT EXISTS temp.search_terms USING fts5vocab(main, search_index, row)`);

/** The words of the text index near a word, for the pass that forgives slips. */
function nearTerms(c: Ctx, word: string): string[] {
  const max = slips(word);
  if (!max) return [];
  vocabulary(c);
  return c.db.all<{ term: string }>(sql`SELECT term FROM temp.search_terms WHERE length(term) >= ${word.length - max}`).flatMap(({ term }) => (near(word, term) ? [term] : []));
}

/** The words of the text index with the root of a word: «vuelo» for «vuelos». The index keeps them folded, as `stem` wants them. */
function rootTerms(c: Ctx, word: string): string[] {
  const root = stem(word);
  if (root.length < 3) return [];
  vocabulary(c);
  const start = root.slice(0, 2);
  return c.db.all<{ term: string }>(sql`SELECT term FROM temp.search_terms WHERE term >= ${start} AND term < ${`${start}\u{10FFFF}`}`).flatMap(({ term }) => (term !== word && stem(term) === root ? [term] : []));
}

/** What the text index finds for one word: titles and text of tasks, pages, projects, comments and files. */
function indexed(c: Ctx, word: string, typos: boolean): Map<string, Indexed> {
  const terms = [...new Set([`"${word}"*`, ...rootTerms(c, word).map((term) => `"${term}"`), ...(typos ? nearTerms(c, word).map((term) => `"${term}"`) : [])])];
  const rows = c.db.all<Indexed>(sql`
    SELECT i.entity_type AS type, i.entity_id AS id, i.project_id, i.task_id, i.title, snippet(search_index, 5, '', '', '…', 16) AS excerpt
    FROM search_index i
    JOIN projects p ON p.id = i.project_id
    LEFT JOIN tasks k ON k.id = i.task_id
    WHERE search_index MATCH ${terms.join(' OR ')}
      AND p.archived_at IS NULL AND k.archived_at IS NULL
      AND p.space_id IN (SELECT value FROM json_each(${readable(c)}))
    ORDER BY bm25(search_index, 0, 0, 0, 0, 5, 1)
    LIMIT 500`);
  return new Map(rows.map((row) => [`${row.type}:${row.id}`, row]));
}

/** Tasks of Jira count only in a project the caller can read. */
function jiraOf(jira: JiraState | null | undefined, projects: ReturnType<typeof projectsOf>): Found[] {
  const project = jira && projects.find((p) => p.id === jira.project_id);
  if (!jira || !project) return [];
  return jira.items.map((item) => ({
    type: 'jira',
    id: item.key,
    project_id: project.id,
    project_key: project.key,
    task_key: item.key,
    title: item.title,
    fields: [field(item.title, 3), field(item.key, 3), field(`${item.status} ${item.type.name}`, 1), field(project.name, 1)],
    notes: [],
    task: { project_id: project.id, blocked: false, for_launch: false, category: item.category, closed_at: item.category === 'done' ? item.since : null, at: item.updated_at },
  }));
}

export interface SearchOptions {
  limit?: number;
  /** What was last read from Jira: its tasks are found too. */
  jira?: JiraState | null;
  /** What the words mean, from the model: what means the same is found too, without the words. */
  meaning?: {
    vector: ArrayLike<number>;
    model: string;
    min?: number | Floor;
    /** What only the meaning finds when one or two words were all found, as a name looked up: it has to be this close. */
    sure?: number | Floor;
    /** When not every word was found: what has only some of them and means less than this is noise, and is left out. */
    noise?: number | Floor;
  } | null;
}

/** How far down each list still counts when both are joined by their places (reciprocal rank fusion). */
const FUSE = 60;
/** When every word was found, what the meaning counts beside the words. */
const MEANING_WEIGHT = 0.5;
/** When only some words were found, what sharing one adds to how close a text means: a tie breaker, no more. */
const WORD_EDGE = 0.01;

const projectsFor = (c: Ctx, projects: ReturnType<typeof projectsOf>) => projects.map((p) => ({ id: p.id, names: [p.name, p.key, ...p.former] }));

/** What the model should read of a search: the words as written, or only the ones that are not filters. Empty when there is nothing to look for. */
export function meaningText(c: Ctx, query: string): string {
  const asked = parseQuery(query, projectsFor(c, projectsOf(c)), new Date(c.now));
  if (!asked.words.length) return '';
  return Object.keys(asked.filters).length ? asked.words.join(' ') : query.trim().slice(0, 300);
}

/**
 * Every word as written, then forgiving slips, then some of the words (then each hit says `some`). Filter words
 * («bloqueadas», «para lanzar», «de <proyecto>», «hechas esta semana») leave only the tasks that pass them.
 */
export function search(c: Ctx, query: string, options: SearchOptions = {}): SearchHit[] {
  const { limit = 30, jira, meaning } = options;
  const projects = projectsOf(c);
  const asked = parseQuery(query, projectsFor(c, projects), new Date(c.now));
  if (!asked.all.length) return [];
  const byId = new Map(projects.map((p) => [p.id, p]));

  const found: Found[] = [
    ...tasksOf(c).map((t): Found => {
      const project = byId.get(t.project_id)!;
      return {
        type: 'task',
        id: t.id,
        project_id: t.project_id,
        project_key: project.key,
        task_key: t.key,
        title: t.title,
        fields: [field(t.title, 3), field(`${t.key} ${t.former ?? ''}`, 3), field(t.labels, 2), field(`${project.name} ${project.key}`, 1), field(t.reason, 1), field(t.note, 1)],
        notes: [t.reason, t.note],
        task: {
          project_id: t.project_id,
          blocked: !!t.blocked_at && isOpen(t.category),
          for_launch: !!t.for_launch,
          category: t.category,
          closed_at: t.closed_at,
          // As the app counts it: in progress, or a task to do with a part of it moving.
          started: t.category === 'doing' || ((t.category === 'todo' || t.category === 'backlog') && !t.parent_id && !!t.moving),
          at: t.updated_at,
        },
      };
    }),
    ...jiraOf(jira, projects),
    ...projects.map((p): Found => ({ type: 'project', id: p.id, project_id: p.id, project_key: p.key, task_key: null, title: p.name, fields: [field([p.name, p.key, ...p.former].join(' '), 3), field(p.note, 1)], notes: [p.note] })),
  ];

  type Hit = { item: Found; excerpt: string; meaning?: true };
  const keyOf = (x: { type: string; id: string }) => `${x.type}:${x.id}`;
  const find = (words: string[], filters: FindFilters): { hits: Hit[]; some: boolean; words: number } => {
    if (!words.length) {
      const when = (x: Found) => (filters.done ? x.task!.closed_at : x.task!.at) ?? '';
      const hits = found.filter((x) => x.task && passes(x.task, filters)).sort((a, b) => when(b).localeCompare(when(a))).map((item) => ({ item, excerpt: '' }));
      return { hits, some: false, words: hits.length };
    }
    // The text index, word by word, both ways. What only it knows (pages, comments, files) joins the rest.
    const index = { exact: words.map((word) => indexed(c, word, false)), typos: words.map((word) => indexed(c, word, true)) };
    const taskKey = new Map(found.flatMap((x) => (x.type === 'task' ? [[x.id, x.task_key]] : [])));
    const known = new Set(found.map(keyOf));
    for (const row of index.typos.flatMap((m) => [...m.values()])) {
      if (known.has(keyOf(row))) continue;
      known.add(keyOf(row));
      found.push({ type: row.type, id: row.id, project_id: row.project_id, project_key: byId.get(row.project_id)?.key ?? null, task_key: (row.task_id && taskKey.get(row.task_id)) || null, title: row.title, fields: [field(row.title, row.type === 'page' ? 3 : 1)], notes: [] });
    }
    // What means the same, among what this caller can read only: `nearest` leaves the rest out before comparing.
    // Every score is kept, to tell later a word found by chance from one that belongs.
    const scores = meaning ? nearest(c, meaning.vector, meaning.model, { limit: Infinity }) : [];
    const scoreOf = new Map(scores.map((row) => [keyOf(row), row]));
    const near = scores.filter((row) => row.score >= floorOf(meaning?.min ?? -1, row.centered)).slice(0, 40);
    for (const row of near) {
      if (known.has(keyOf(row))) continue;
      known.add(keyOf(row));
      found.push({ type: row.type, id: row.id, project_id: row.project_id, project_key: byId.get(row.project_id)?.key ?? null, task_key: null, title: row.title, fields: [field(row.title, 3)], notes: [] });
    }
    const allowed = found.filter((x) => (tasksOnly(filters) ? !!x.task && passes(x.task, filters) : !filters.project || x.project_id === filters.project));
    const ranked = rank(allowed, (x) => x.fields, words, (x, w, typos) => ((typos ? index.typos : index.exact)[w]!.has(keyOf(x)) ? 0.6 : 0));
    const lexical = ranked.hits.map(({ item }): Hit => {
      const text = index.typos.map((m) => m.get(keyOf(item))?.excerpt).find((e) => e?.trim());
      const inTitle = words.every((word) => wordIn(word, item.fields[0]!.tokens, true) > 0);
      const note = inTitle ? undefined : item.notes.find((n) => n && words.some((word) => wordIn(word, field(n).tokens, true) > 0));
      return { item, excerpt: note ?? text ?? '' };
    });
    if (!scores.length) return { hits: lexical, some: ranked.some, words: lexical.length };
    const byKey = new Map(allowed.map((x) => [keyOf(x), x]));
    const everyWord = !ranked.some && lexical.length > 0;
    // With only some of the words, what shares one by chance and means nothing near is left out: it would only push
    // down what is meant. What has no vector (a comment, a file, Jira) stays.
    const noise = meaning?.noise;
    const kept = everyWord || noise === undefined ? lexical : lexical.filter(({ item }) => {
      const row = scoreOf.get(keyOf(item));
      return !row || row.score >= floorOf(noise, row.centered);
    });
    const byWords = new Map(kept.map((hit) => [keyOf(hit.item), hit]));
    const sure = meaning?.sure;
    // One or two words, all found: a name looked up more than an idea.
    const looked = everyWord && sure !== undefined && words.length <= 2;
    const semantic = near.flatMap((row) => {
      const item = byKey.get(keyOf(row));
      if (!item) return [];
      return looked && !byWords.has(keyOf(row)) && row.score < floorOf(sure!, row.centered) ? [] : [item];
    });
    const score = new Map<string, number>();
    if (everyWord) {
      // Every word found: both lists joined by their places, the words leading.
      kept.forEach(({ item }, i) => score.set(keyOf(item), 1 / (FUSE + i)));
      semantic.forEach((item, i) => score.set(keyOf(item), (score.get(keyOf(item)) ?? 0) + MEANING_WEIGHT / (FUSE + i)));
    } else {
      // Only some words, or none: the meaning leads, by how close it is. Joined by places instead, a task that shares one
      // word by chance and is somewhat near went above the one plainly meant. A shared word only breaks a near tie; what
      // has no vector is put at the floor of the noise.
      const bottom = floorOf(noise ?? -1, scores[0]!.centered);
      for (const { item } of kept) score.set(keyOf(item), (scoreOf.get(keyOf(item))?.score ?? bottom) + WORD_EDGE);
      for (const item of semantic) if (!score.has(keyOf(item))) score.set(keyOf(item), scoreOf.get(keyOf(item))!.score);
    }
    const hits = [...kept.map((hit) => hit.item), ...semantic.filter((item) => !byWords.has(keyOf(item)))]
      .sort((a, b) => score.get(keyOf(b))! - score.get(keyOf(a))!)
      .map((item): Hit => byWords.get(keyOf(item)) ?? { item, excerpt: '', meaning: true });
    return { hits, some: ranked.some, words: lexical.length };
  };
  const first = find(asked.words, asked.filters);
  const some = first.some;
  let hits = first.hits;
  // «Hecha en casa» may be a title and not a filter: only when every word is there.
  if (!first.words && asked.words.length && Object.keys(asked.filters).length) {
    const plain = find(asked.all, {});
    if (plain.words && !plain.some) hits = plain.hits;
  }

  const exact = keysIn(query.toUpperCase()).flatMap((key) => findTask(c, key) ?? []);
  const out: SearchHit[] = exact.map((task) => ({ type: 'task', id: task.id, project_key: byId.get(task.project_id)?.key ?? null, task_key: task.key, title: task.title, excerpt: '' }));
  for (const { item, excerpt, meaning: means } of hits) {
    if (out.length >= limit) break;
    if (out.some((hit) => hit.type === item.type && hit.id === item.id)) continue;
    out.push({ type: item.type, id: item.id, project_key: item.project_key, task_key: item.task_key, title: item.title, excerpt, ...(means ? { meaning: true as const } : some && { some: true as const }) });
  }
  return out;
}
