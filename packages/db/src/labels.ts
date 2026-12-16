import { BoardError, LIMITS, newId, requiredText, t, type Input, type Label } from '@task-board/core';
import { asc, eq, sql } from 'drizzle-orm';
import { Ctx, diff, notFound } from './context.ts';
import * as s from './schema.ts';

const dto = ({ id, name, icon, color }: typeof s.labels.$inferSelect): Label => ({ id, name, icon, color });
const nameOf = (text: string) => requiredText(t('field.name'), text, LIMITS.title);
const byName = (c: Ctx, name: string) => c.db.select().from(s.labels).where(sql`${s.labels.name} = ${name} COLLATE NOCASE`).get();

export const listLabels = (c: Ctx): Label[] => c.db.select().from(s.labels).orderBy(asc(s.labels.name)).all().map(dto);

export function createLabel(c: Ctx, input: Input<'createLabel'>): Label {
  const name = nameOf(input.name);
  if (byName(c, name)) throw new BoardError('duplicate', { what: name });
  const row = { id: newId(), name, icon: input.icon ?? null, color: input.color ?? null, created_at: c.now };
  c.db.insert(s.labels).values(row).run();
  c.emit({ entity: 'label', id: row.id, op: 'created', changes: { name: [null, name] } });
  return dto(row);
}

export function patchLabel(c: Ctx, id: string, input: Input<'patchLabel'>): Label {
  c.requireOwner();
  const row = c.db.select().from(s.labels).where(eq(s.labels.id, id)).get();
  if (!row) throw notFound(id);
  const patch = { ...input, ...(input.name !== undefined && { name: nameOf(input.name) }) };
  if (patch.name && ![undefined, id].includes(byName(c, patch.name)?.id)) throw new BoardError('duplicate', { what: patch.name });
  const changes = diff(row, patch);
  if (!Object.keys(changes).length) return dto(row);
  c.db.update(s.labels).set(patch).where(eq(s.labels.id, id)).run();
  c.emit({ entity: 'label', id, op: 'updated', changes });
  return dto({ ...row, ...patch } as typeof row);
}

/** Leaves the task with exactly these labels, creating the new ones. Returns `[before, after]` when something changed. */
export function ensureLabels(c: Ctx, taskId: string, names: string[]): [string[], string[]] | null {
  const before = c.db.select({ label: s.labels }).from(s.taskLabels).innerJoin(s.labels, eq(s.labels.id, s.taskLabels.label_id)).where(eq(s.taskLabels.task_id, taskId)).all().map((r) => r.label);
  const wanted = new Map(names.map((name) => byName(c, nameOf(name)) ?? createLabel(c, { name })).map((label) => [label.id, label.name]));
  if (before.length === wanted.size && before.every((label) => wanted.has(label.id))) return null;
  c.db.delete(s.taskLabels).where(eq(s.taskLabels.task_id, taskId)).run();
  for (const label_id of wanted.keys()) c.db.insert(s.taskLabels).values({ task_id: taskId, label_id }).run();
  return [before.map((label) => label.name), [...wanted.values()]];
}
