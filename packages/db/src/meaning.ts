import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { SimilarTask, StatusCategory } from '@task-board/core';
import type { Ctx } from './context.ts';

/** What has a meaning of its own: a task, a project or a page, with the text of its document. */
export type MeaningType = 'task' | 'project' | 'page';
const TYPES: MeaningType[] = ['task', 'project', 'page'];

export interface Passage {
  type: MeaningType;
  id: string;
  text: string;
  hash: string;
}

/** Long enough for what the model reads (about 512 pieces of words); the rest of a long document does not count. */
const LONGEST = 4000;

const passageText = (title: string, body: string): string => `${title.trim()}\n${body.trim()}`.trim().slice(0, LONGEST);
const hashOf = (model: string, text: string): string => createHash('sha256').update(`${model}\n${text}`).digest('hex');

/** Little-endian float32, as the table keeps it. */
export function toBlob(vector: ArrayLike<number>): Uint8Array {
  const out = new Uint8Array(vector.length * 4);
  const view = new DataView(out.buffer);
  for (let i = 0; i < vector.length; i++) view.setFloat32(i * 4, vector[i]!, true);
  return out;
}

export function fromBlob(blob: Uint8Array): Float32Array {
  // A copy: the bytes SQLite hands out need not be aligned for a Float32Array.
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  const out = new Float32Array(blob.byteLength / 4);
  for (let i = 0; i < out.length; i++) out[i] = view.getFloat32(i * 4, true);
  return out;
}

const dot = (a: Float32Array, b: Float32Array): number => {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i]! * b[i]!;
  return sum;
};

interface Source {
  type: MeaningType;
  id: string;
  title: string;
  body: string;
  model: string | null;
  hash: string | null;
}

/** Every text that needs its vector made again: new, changed, or made by another model. Archived ones too, so a restore finds them ready. */
export function passagesToMake(c: Ctx, model: string, limit = Infinity): { passages: Passage[]; total: number; done: number } {
  const rows = c.db.all<Source>(sql`
    SELECT i.entity_type AS type, i.entity_id AS id, i.title, i.body, v.model, v.hash
    FROM search_index i
    LEFT JOIN vectors v ON v.entity_type = i.entity_type AND v.entity_id = i.entity_id
    WHERE i.entity_type IN ('task', 'project', 'page')
    ORDER BY i.rowid DESC`);
  const passages: Passage[] = [];
  let done = 0;
  for (const row of rows) {
    const text = passageText(row.title, row.body);
    const hash = hashOf(model, text);
    if (row.model === model && row.hash === hash) done++;
    else if (passages.length < limit) passages.push({ type: row.type, id: row.id, text, hash });
  }
  return { passages, total: rows.length, done };
}

/** Keeps what was made, unless the text changed meanwhile: then the next round makes it again. */
export function saveVectors(c: Ctx, model: string, made: { passage: Passage; vector: ArrayLike<number> }[]): void {
  for (const { passage, vector } of made) {
    c.db.run(sql`
      INSERT INTO vectors (entity_type, entity_id, model, hash, vector) VALUES (${passage.type}, ${passage.id}, ${model}, ${passage.hash}, ${toBlob(vector)})
      ON CONFLICT (entity_type, entity_id) DO UPDATE SET model = excluded.model, hash = excluded.hash, vector = excluded.vector`);
  }
}

/** Vectors of another model, or of something that is no longer there. */
export function dropStaleVectors(c: Ctx, model: string): number {
  const before = c.db.get<{ n: number }>(sql`SELECT count(*) AS n FROM vectors`)!.n;
  c.db.run(sql`DELETE FROM vectors WHERE model != ${model}
    OR NOT EXISTS (SELECT 1 FROM search_index i WHERE i.entity_type = vectors.entity_type AND i.entity_id = vectors.entity_id)`);
  return before - c.db.get<{ n: number }>(sql`SELECT count(*) AS n FROM vectors`)!.n;
}

export interface Near {
  type: MeaningType;
  id: string;
  project_id: string;
  title: string;
  /** Cosine, from -1 to 1, after the mean is taken away when there are enough vectors. */
  score: number;
  /** Whether the mean was taken away: which side of a `Floor` the score is on. */
  centered: boolean;
}

/** How alike counts, on each scale of scores (see `nearest`). A number is the same on both. */
export interface Floor {
  centered: number;
  raw: number;
}

export interface NearOptions {
  types?: MeaningType[];
  limit?: number;
  /** Less alike than this does not count. */
  min?: number | Floor;
  /** Left out, as a task that was just made. */
  except?: string[];
}

export const floorOf = (min: number | Floor, centered: boolean): number => (typeof min === 'number' ? min : centered ? min.centered : min.raw);

/** From this many vectors on, their mean says what all texts share; below it, scores stay as the model gives them. */
export const CENTER_FROM = 50;

/**
 * What means most like a vector, among what the caller can read. The spaces are filtered in SQL before anything is
 * compared, and the project is always the live one of the task or page: a task moved into a closed space is gone.
 *
 * The model puts every text in a narrow cone (unrelated ones score about 0.83, close ones 0.87), and a few short texts
 * come near everything. So, with enough vectors, each one is compared after taking away the mean of the ones the caller
 * can read: what all of them share stops counting, and the scores spread (unrelated under about 0.2, close over 0.25).
 */
export function nearest(c: Ctx, vector: ArrayLike<number>, model: string, options: NearOptions = {}): Near[] {
  const { types = TYPES, limit = 20, min = -1, except = [] } = options;
  const rows = c.db.all<{ type: MeaningType; id: string; project_id: string; title: string; vector: Uint8Array }>(sql`
    SELECT v.entity_type AS type, v.entity_id AS id, p.id AS project_id, coalesce(k.title, g.title, p.name) AS title, v.vector
    FROM vectors v
    LEFT JOIN tasks k ON v.entity_type = 'task' AND k.id = v.entity_id
    LEFT JOIN pages g ON v.entity_type = 'page' AND g.id = v.entity_id
    JOIN projects p ON p.id = (CASE v.entity_type WHEN 'task' THEN k.project_id WHEN 'page' THEN g.project_id ELSE v.entity_id END)
    WHERE v.model = ${model}
      AND p.archived_at IS NULL AND k.archived_at IS NULL AND g.archived_at IS NULL
      AND p.space_id IN (SELECT value FROM json_each(${JSON.stringify(c.readable)}))`);
  if (!rows.length) return [];
  const vectors = rows.map((row) => fromBlob(row.vector));
  const centered = rows.length >= CENTER_FROM;
  const floor = floorOf(min, centered);
  const mean = new Float32Array(vector.length);
  if (centered) for (const v of vectors) for (let i = 0; i < mean.length; i++) mean[i]! += v[i]! / vectors.length;
  const unit = (v: ArrayLike<number>): Float32Array => {
    const out = Float32Array.from(v, (x, i) => x - mean[i]!);
    const norm = Math.sqrt(dot(out, out)) || 1;
    for (let i = 0; i < out.length; i++) out[i] = out[i]! / norm;
    return out;
  };
  const query = unit(vector);
  const left = new Set(except);
  return rows
    .flatMap(({ vector: _, ...row }, i) => (types.includes(row.type) && !left.has(row.id) ? [{ ...row, score: dot(query, unit(vectors[i]!)), centered }] : []))
    .filter((row) => row.score >= floor)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

/** The text of a new task, as the model reads it: the same as its passage. */
export function taskPassage(c: Ctx, taskId: string): string | null {
  const row = c.db.get<{ title: string; body: string }>(sql`SELECT title, body FROM search_index WHERE entity_type = 'task' AND entity_id = ${taskId}`);
  return row ? passageText(row.title, row.body) : null;
}

/** Tasks that mean about the same as a new one: so an agent sees what already exists before it adds a copy. */
export function similarTasks(c: Ctx, vector: ArrayLike<number>, model: string, taskId: string, min: number | Floor, limit = 5): SimilarTask[] {
  const near = nearest(c, vector, model, { types: ['task'], except: [taskId], min, limit });
  if (!near.length) return [];
  const rows = c.db.all<{ id: string; key: string; project_key: string; category: StatusCategory }>(sql`
    SELECT k.id, k.key, p.key AS project_key, st.category FROM tasks k JOIN projects p ON p.id = k.project_id JOIN statuses st ON st.id = k.status_id
    WHERE k.id IN (SELECT value FROM json_each(${JSON.stringify(near.map((x) => x.id))}))`);
  const byId = new Map(rows.map((row) => [row.id, row]));
  return near.flatMap((x) => {
    const row = byId.get(x.id);
    return row ? [{ key: row.key, project_key: row.project_key, title: x.title, category: row.category, score: Math.round(x.score * 1000) / 1000 }] : [];
  });
}
