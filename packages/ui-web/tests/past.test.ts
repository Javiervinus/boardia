import type { ActorRef, BoardEvent, DocumentVersion, Task } from '@task-board/core';
import { expect, test } from 'vitest';
import { linesOf, parts, versionsOf, whatOf } from '../src/past.ts';

const me: ActorRef = { id: 'me', name: 'Ana', kind: 'person' };
const bot: ActorRef = { id: 'bot', name: 'Agente', kind: 'agent' };
const bodies = ['Uno.\n', 'Uno.\n\nDos.\n', 'Uno.\n\nTres.\n\nCuatro.\n', 'Uno.\n\nDos.\n'];
const list = bodies.map((body, i) => ({ id: `v${i + 1}`, number: i + 1, state: 'saved', author: i % 2 ? bot : me, created_at: `2026-03-0${i + 1}T15:00:00.000Z`, body }) as unknown as DocumentVersion).reverse();

test('each version says what it changed', () => {
  const versions = versionsOf(list);
  expect(versions.map((v) => v.number)).toEqual([4, 3, 2, 1]);
  expect(whatOf(versions[0]!, 'me')).toMatch(/^Volvió a la del 2 de marzo/);
  expect(whatOf(versions[1]!, 'me')).toBe('Cambiaste 2 partes');
  expect(whatOf(versions[2]!, 'me')).toBe('Agregó 1 parte');
  expect(whatOf(versions[3]!, 'me')).toBe('Creaste la página');
});

test('moving a part is a change of order', () => {
  expect(parts('A.\n\nB.\n', 'B.\n\nA.\n')).toEqual({ kind: 'changed', n: 0 });
  expect(parts('A.\n\nB.\n', 'A.\n')).toEqual({ kind: 'removed', n: 1 });
});

test('one list for people, agents and commits', () => {
  const event = (seq: number, op: string, actor: ActorRef, changes: BoardEvent['changes'], task_id = 't') => ({ id: `e${seq}`, seq, op, actor, changes, task_id, entity_id: task_id, entity_type: 'task', at: `2026-03-01T15:0${seq}:00.000Z` }) as unknown as BoardEvent;
  const lines = linesOf({
    task: { id: 't' } as Task,
    events: [event(5, 'moved', bot, { status: ['todo', 'done'] }, 'kid'), event(4, 'moved', bot, { position: ['a', 'b'] }), event(3, 'updated', me, { title: ['Ab', 'Abc'] }), event(2, 'updated', me, { title: ['A', 'Ab'] }), event(1, 'created', me, { title: [null, 'A'] })],
    versions: versionsOf(list).slice(2),
    comments: [],
    commits: [{ sha: '1', title: 'Fix it', at: '2026-02-27T15:00:00.000Z', task_key: 'A-1' }],
    titles: () => 'Parte',
    states: (x) => x,
    me: 'me',
  });
  expect(lines.map((x) => [x.who, x.what, x.note])).toEqual([
    ['Agente', 'cambió el texto', undefined],
    ['Agente', 'terminó «Parte»', undefined],
    ['Tú', 'cambiaste el título', 'Abc'],
    ['Tú', 'creaste la tarea', undefined],
    ['Git', 'recibió 1 commit', 'Fix it'],
  ]);
});
