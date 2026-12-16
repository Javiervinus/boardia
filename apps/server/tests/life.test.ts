import { addDays, dayOf, MONTHS } from '@task-board/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fails, testBoard, type TestBoard } from './helpers.ts';

// The board reads days in the zone of its computer: here, the one of Ecuador.
process.env.TZ = 'America/Guayaquil';

let board: TestBoard;
beforeAll(async () => {
  board = await testBoard();
  await board.owner.createSpace({ name: 'Vida', outside_work: true });
  await board.owner.createProject({ key: 'VIDA', name: 'Vida', space: 'Vida' });
  await board.owner.createProject({ key: 'FARO', name: 'El Faro', space: 'personal' });
});
afterAll(() => board.close());

const today = () => dayOf();
/** The next day of the month `n`: this month when it has not passed, else the next one that has it. */
const nextNumbered = (n: number) => {
  for (let day = today(); ; day = addDays(day, 1)) if (Number(day.slice(8)) === n) return day;
};
const local = (day: string, hour: number) => {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return new Date(y, m - 1, d, hour);
};

describe('dates in words', () => {
  it('reads the words of a new task on the day of the server and says what it read', async () => {
    const task = await board.owner.createTask({ project: 'FARO', title: 'Pagar el dominio', due_text: 'mañana' });
    expect(task).toMatchObject({ title: 'Pagar el dominio', due_date: addDays(today(), 1), when: { phrase: 'mañana', has_time: false } });
  });

  it('takes the date out of the title, keeps the hour in it and does not save the hour', async () => {
    const task = await board.owner.createTask({ project: 'VIDA', title: 'Pagar la luz antes del 15 a las 10', date_in_title: true });
    expect(task).toMatchObject({ title: 'Pagar la luz a las 10', due_date: nextNumbered(15), when: { phrase: 'antes del 15', has_time: true } });
    const plain = await board.owner.createTask({ project: 'VIDA', title: 'Llamar a mamá', date_in_title: true });
    expect(plain).toMatchObject({ title: 'Llamar a mamá', due_date: null, when: { phrase: null, has_time: false } });
  });

  it('changes a date with words, and refuses words it does not understand or two dates', async () => {
    const task = await board.owner.createTask({ project: 'FARO', title: 'Renovar' });
    const changed = await board.owner.patchTask(task.key, { due_text: 'fin de mes' });
    const [y, m] = today().split('-').map(Number) as [number, number];
    expect(changed.due_date).toBe(`${y}-${String(m).padStart(2, '0')}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`);
    await fails(board.owner.patchTask(task.key, { due_text: 'cuando pueda' }), 'due_unclear');
    await fails(board.owner.patchTask(task.key, { due_text: 'mañana', due_date: '2030-01-01' }), 'due_twice');
    expect((await board.owner.task(task.key)).task.due_date).toBe(changed.due_date);
  });

  it('reads words without saving anything', async () => {
    const read = await board.agent.due('el 15 de enero');
    expect(read).toMatchObject({ phrase: 'el 15 de enero', today: today(), has_time: false });
    expect(read.due_date).toMatch(/^\d{4}-01-15$/);
    expect(read.due_date! > today()).toBe(true);
    expect(MONTHS[0]).toBe('enero');
  });
});

describe('outside work', () => {
  it('leaves Vida out of the list of work, and gives it when it is asked for', async () => {
    const work = await board.owner.tasks({ work: true });
    expect(work.some((t) => t.project_key === 'VIDA')).toBe(false);
    expect(work.some((t) => t.project_key === 'FARO')).toBe(true);
    expect((await board.owner.tasks({ work: true, space: 'Vida' })).every((t) => t.project_key === 'VIDA')).toBe(true);
    expect((await board.owner.tasks()).some((t) => t.project_key === 'VIDA')).toBe(true);
    expect((await board.owner.spaces()).find((x) => x.name === 'Vida')).toMatchObject({ outside_work: true });
  });

  it('only the owner marks a space outside work', async () => {
    await fails(board.agent.patchSpace('personal', { outside_work: true }), 'owner_only');
  });

  it('groups Vida by date, with the done ones and without the canceled ones', async () => {
    const add = (title: string, due_date?: string) => board.owner.createTask({ project: 'VIDA', title, ...(due_date && { due_date }) });
    const late = await add('Vencida', addDays(today(), -2));
    const now = await add('De hoy', today());
    const later = await add('Más adelante', addDays(today(), 40));
    const done = await add('Hecha');
    await board.owner.doneTask(done.key);
    const gone = await add('Cancelada');
    await board.owner.cancelTask(gone.key);
    const list = await board.owner.life();
    expect(list.today).toBe(today());
    expect(list.spaces.map((x) => x.name)).toEqual(['Vida']);
    expect(list.groups.map((x) => x.group)).toEqual(['late', 'today', 'week', 'later', 'none', 'done']);
    const keys = Object.fromEntries(list.groups.map((x) => [x.group, x.tasks.map((t) => t.key)]));
    expect(keys.late).toContain(late.key);
    expect(keys.today).toContain(now.key);
    expect(keys.later).toContain(later.key);
    expect(keys.done).toEqual([done.key]);
    expect(Object.values(keys).flat()).not.toContain(gone.key);
    expect(Object.values(keys).flat().every((key) => key.startsWith('VIDA-'))).toBe(true);
  });

  it('gives the reminders of the eve and the morning inside the window', async () => {
    const tomorrow = await board.owner.createTask({ project: 'VIDA', title: 'Llevar el auto', due_date: addDays(today(), 1) });
    const found = await board.owner.lifeReminders(local(today(), 0), local(addDays(today(), 1), 23));
    const mine = found.filter((x) => x.task.id === tomorrow.id);
    expect(mine.map((x) => [x.kind, x.when, x.at])).toEqual([
      ['eve', 'mañana', local(today(), 19).toISOString()],
      ['morning', 'hoy', local(addDays(today(), 1), 8).toISOString()],
    ]);
    expect(found.every((x) => x.task.project_key === 'VIDA')).toBe(true);
    const wrong = await fetch(`${board.server.url}/api/v1/life/reminders?since=ayer&until=hoy`, { headers: { authorization: `Bearer ${board.ownerToken}` } });
    expect([wrong.status, ((await wrong.json()) as { error: { code: string } }).error.code]).toEqual([400, 'invalid']);
  });
});

describe('projects without a repository', () => {
  it('count nothing for launch and say nothing of commits until one is linked', async () => {
    await board.owner.createTask({ project: 'FARO', title: 'Para lanzar', for_launch: true });
    const before = (await board.owner.overview()).projects.find((x) => x.project.key === 'FARO')!;
    expect(before.launch).toEqual({ open: 0, total: 0 });
    expect(before.health.filter((flag) => ['no_data', 'quiet', 'moving'].includes(flag))).toEqual([]);
    await board.owner.linkRepo('FARO', { machine: 'uno', path: '/repos/faro' });
    const after = (await board.owner.overview()).projects.find((x) => x.project.key === 'FARO')!;
    expect(after.launch).toEqual({ open: 1, total: 1 });
    expect(after.health).toContain('moving');
  });
});
