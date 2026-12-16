import { afterEach, expect, it } from 'vitest';
import { jiraCloudId, jiraFields, jiraMemory, jiraSite, readJira } from '../src/index.ts';
import { DEV, FAKE, fakeJira, type FakeIssue } from './fake-jira.ts';

let fake: Awaited<ReturnType<typeof fakeJira>>;
afterEach(() => fake?.close());

const NOW = { id: 42, name: 'Sprint 42', state: 'active', endDate: '2030-01-18T17:00:00.000-0500' };
const PAST = { id: 41, name: 'Sprint 41', state: 'closed' };
const start = async (issues: FakeIssue[]) => {
  fake = await fakeJira(issues);
  const access = { ...FAKE, cloud_id: await jiraCloudId(FAKE.site, fake.hosts) };
  const memory = jiraMemory();
  return { access, memory, read: async () => readJira(access, await jiraFields(access, fake.hosts), fake.hosts, memory) };
};

it('understands how a site is written, and only Atlassian', () => {
  for (const text of ['acme', ' ACME.atlassian.net ', 'https://acme.atlassian.net/jira/software/projects/X']) expect(jiraSite(text)).toBe('acme');
  for (const text of ['', 'http://acme.atlassian.net', 'https://example.com', 'acme.example.com', 'acme.atlassian.net.example.com', 'acme/../x']) expect(jiraSite(text)).toBeNull();
});

it('keeps what is open and what the sprint already finished', async () => {
  const { read } = await start([
    { key: 'AC-1', title: ' Pagos​  en   cuotas ', state: 'indeterminate', status: 'En revisión', due: '2030-01-15', sprints: [PAST, NOW], epic: 'AC-90' },
    { key: 'AC-2', title: 'Hecha en el sprint', state: 'done', sprints: [NOW] },
    { key: 'AC-3', title: 'Hecha antes', state: 'done', sprints: [PAST] },
    { key: 'OPS_X-4', title: 'Sin sprint' },
  ]);
  const { sprints, items } = await read();
  expect(sprints).toEqual([{ id: '42', name: 'Sprint 42', ends_at: '2030-01-18T22:00:00.000Z' }]);
  expect(items.map((x) => [x.key, x.category, x.sprint])).toEqual([['AC-1', 'doing', '42'], ['AC-2', 'done', '42'], ['OPS_X-4', 'todo', null]]);
  expect(items[0]).toEqual({
    key: 'AC-1',
    title: 'Pagos[U+200B] en cuotas',
    url: 'https://acme.atlassian.net/browse/AC-1',
    status: 'En revisión',
    category: 'doing',
    due_date: '2030-01-15',
    updated_at: '2030-01-10T14:00:00.000Z',
    parent_key: null,
    sprint: '42',
    status_id: '0',
    column: null,
    type: { kind: 'task', name: 'Tarea' },
    assignee: 'Ana',
    mine: true,
    since: '2030-01-01T14:00:00.000Z',
    code: null,
  });
});

it('puts a subtask in the sprint of its parent, also when the parent is of someone else', async () => {
  const { read } = await start([
    { key: 'AC-1', title: 'Principal', sprints: [NOW] },
    { key: 'AC-2', title: 'Parte', subtaskOf: 'AC-1' },
    { key: 'AC-3', title: 'Parte de otra persona', subtaskOf: 'AC-9' },
    { key: 'AC-9', title: 'De otra persona', sprints: [NOW], other: true },
  ]);
  const { items } = await read();
  expect(items.map((x) => [x.key, x.parent_key, x.sprint, x.mine, x.assignee])).toEqual([
    ['AC-1', null, '42', true, 'Ana'],
    ['AC-2', 'AC-1', '42', true, 'Ana'],
    ['AC-3', 'AC-9', '42', true, 'Ana'],
    ['AC-9', null, '42', false, 'Paula Mena'],
  ]);
});

it('places a task by the columns of the board of its sprint, when the key can read them', async () => {
  const ON_BOARD = { ...NOW, boardId: 7 };
  const { read } = await start([
    { key: 'AC-1', title: 'Primera columna', statusId: '10', sprints: [ON_BOARD] },
    { key: 'AC-2', title: 'Listo para Prod, que la empresa dejó «por hacer»', statusId: '13', sprints: [ON_BOARD] },
    { key: 'AC-3', title: 'Parte de AC-2', statusId: '12', subtaskOf: 'AC-2' },
    { key: 'AC-4', title: 'Terminada', state: 'done', statusId: '14', sprints: [ON_BOARD] },
    { key: 'AC-5', title: 'Estado que el tablero no muestra', statusId: '99', sprints: [ON_BOARD] },
    { key: 'AC-6', title: 'Sin sprint', statusId: '13' },
  ]);
  fake.boards = { 7: [['10', '11'], ['12'], ['13'], ['14', '15']] };
  const categories = async () => (await read()).items.map((x) => [x.key, x.category]);
  const first = await read();
  expect(first.items.map((x) => x.column)).toEqual([0, 2, 1, 3, null, null]);
  expect(first.column_names).toEqual({ 42: ['Columna 1', 'Columna 2', 'Columna 3', 'Columna 4'] });
  expect(await categories()).toEqual([['AC-1', 'todo'], ['AC-2', 'doing'], ['AC-3', 'doing'], ['AC-4', 'done'], ['AC-5', 'todo'], ['AC-6', 'todo']]);
  expect(fake.requests.filter((request) => request.includes('/agile/'))).toEqual(['GET /ex/jira/cloud-1/rest/agile/1.0/board/7/configuration', 'GET /ex/jira/cloud-1/rest/agile/1.0/board/7/configuration']);

  // A key that cannot read the board still reads the tasks, by their category.
  fake.boardsDenied = true;
  expect(await categories()).toEqual([['AC-1', 'todo'], ['AC-2', 'todo'], ['AC-3', 'todo'], ['AC-4', 'done'], ['AC-5', 'todo'], ['AC-6', 'todo']]);
});

it('with the board out of reach, places the tasks by the order of columns he saved', async () => {
  const ON_BOARD = { ...NOW, boardId: 7 };
  const { access, memory } = await start([
    { key: 'AC-1', title: 'Nueva', statusId: '10', status: 'Tareas por hacer', sprints: [ON_BOARD] },
    { key: 'AC-2', title: 'En desarrollo', statusId: '13', status: 'En Dev', sprints: [ON_BOARD] },
    { key: 'AC-3', title: 'Avanzada', statusId: '12', status: 'Avanzado', sprints: [ON_BOARD] },
    { key: 'AC-4', title: 'Terminada', state: 'done', statusId: '14', status: 'Finalizada', sprints: [ON_BOARD] },
    { key: 'AC-5', title: 'Estado nuevo en curso', state: 'indeterminate', statusId: '20', status: 'En revisión', sprints: [ON_BOARD] },
    { key: 'AC-6', title: 'En curso', state: 'indeterminate', statusId: '3', status: 'En curso', sprints: [ON_BOARD] },
    { key: 'AC-7', title: 'Sin sprint, por hacer', statusId: '11', status: 'Listo para Prod' },
  ]);
  fake.boardsDenied = true;
  const order = ['Tareas por hacer', 'En curso', 'Avanzado', 'En Dev', 'Listo para QA', 'Listo para Prod', 'Finalizada'];
  const read = async (saved: string[] | null) => readJira(access, await jiraFields(access, fake.hosts), fake.hosts, memory, saved);

  const ordered = await read(order);
  // «Listo para QA» has no task: it waits hidden. A state he did not name goes after the last column of its kind.
  expect(ordered.column_names).toEqual({ 42: ['Tareas por hacer', 'En curso', 'Avanzado', 'En Dev', 'Listo para Prod', 'En revisión', 'Finalizada'] });
  expect(ordered.items.map((x) => [x.key, x.column, x.category])).toEqual([
    ['AC-1', 0, 'todo'],
    ['AC-2', 3, 'doing'],
    ['AC-3', 2, 'doing'],
    ['AC-4', 6, 'done'],
    ['AC-5', 5, 'doing'],
    ['AC-6', 1, 'doing'],
    ['AC-7', 4, 'doing'],
  ]);

  // Without an order, by the kind of state Jira gives them.
  const plain = await read(null);
  expect(plain.items.map((x) => x.category)).toEqual(['todo', 'todo', 'todo', 'done', 'doing', 'doing', 'todo']);
  expect(plain.column_names).toEqual({});

  // When the board can be read, it is the one that counts.
  fake.boardsDenied = false;
  fake.boards = { 7: [['10'], ['3', '12', '13', '20'], ['11'], ['14']] };
  expect((await read(order)).column_names).toEqual({ 42: ['Columna 1', 'Columna 2', 'Columna 3', 'Columna 4'] });
});

it('reads every page, works without sprints and only asks to read', async () => {
  const { read } = await start(Array.from({ length: 7 }, (_, i) => ({ key: `AC-${i + 1}`, title: `Tarea ${i + 1}`, subtaskOf: i ? 'AC-900' : undefined }) as FakeIssue));
  fake.page = 3;
  fake.sprints = false;
  expect(await read()).toMatchObject({ sprints: [], items: { length: 7 } });
  expect(fake.requests.every((request) => request.startsWith('GET '))).toBe(true);
});

it('tells a wrong site, a rejected key and a silent Jira apart', async () => {
  const { access, read } = await start([]);
  await expect(jiraCloudId('nobody', fake.hosts)).rejects.toMatchObject({ problem: 'site' });
  await expect(readJira({ ...access, token: 'otra' }, { sprint: null, dev: null }, fake.hosts)).rejects.toMatchObject({ problem: 'key' });
  fake.down = true;
  await expect(read()).rejects.toMatchObject({ problem: 'down' });
  await expect(jiraCloudId(FAKE.site, fake.hosts)).rejects.toMatchObject({ problem: 'down' });
});

it('brings the subtasks of someone else under a task of the sprint, and nothing of them out of it', async () => {
  const { read } = await start([
    { key: 'AC-1', title: 'Principal', sprints: [NOW] },
    { key: 'AC-2', title: 'Parte de Paula', subtaskOf: 'AC-1', other: true, state: 'done' },
    { key: 'AC-3', title: 'Parte de Paula, fuera del sprint', subtaskOf: 'AC-4', other: true },
    { key: 'AC-4', title: 'Sin sprint' },
  ]);
  const { items } = await read();
  expect(items.map((x) => [x.key, x.mine, x.category, x.type.kind])).toEqual([
    ['AC-1', true, 'todo', 'task'],
    ['AC-4', true, 'todo', 'task'],
    ['AC-2', false, 'done', 'sub'],
  ]);
  expect(fake.requests.some((request) => new URL(`http://x${request.split(' ')[1]}`).searchParams.get('jql') === 'parent in (AC-1) AND issuetype in subTaskIssueTypes()')).toBe(true);
});

it('says the kind of each task by its type', async () => {
  const { read } = await start([
    { key: 'AC-1', title: 'a', type: 'Error' },
    { key: 'AC-2', title: 'b', type: 'Historia' },
    { key: 'AC-3', title: 'c', type: 'Mejora' },
    { key: 'AC-4', title: 'd', type: 'Iniciativa', level: 1 },
    { key: 'AC-5', title: 'e', subtaskOf: 'AC-3', assignee: null },
  ]);
  const { items } = await read();
  expect(items.map((x) => [x.type.kind, x.type.name, x.assignee])).toEqual([
    ['bug', 'Error', 'Ana'],
    ['story', 'Historia', 'Ana'],
    ['task', 'Mejora', 'Ana'],
    ['epic', 'Iniciativa', 'Ana'],
    ['sub', 'Subtarea', null],
  ]);
});

it('counts the days in a column from the last time it came from another one', async () => {
  const ON_BOARD = { ...NOW, boardId: 7 };
  const history = [
    { created: '2030-01-02T10:00:00.000-0500', from: '10', to: '12' },
    { created: '2030-01-05T10:00:00.000-0500', from: '12', to: '13' },
    // From one state to another of the same column: it did not move.
    { created: '2030-01-07T10:00:00.000-0500', from: '13', to: '14' },
  ];
  const { read, memory } = await start([
    { key: 'AC-1', title: 'Movida', statusId: '14', sprints: [ON_BOARD], history },
    { key: 'AC-2', title: 'Nunca movida', statusId: '10', sprints: [ON_BOARD], created: '2029-12-20T09:00:00.000-0500' },
    { key: 'AC-3', title: 'Sin tablero', statusId: '14', history },
  ]);
  fake.boards = { 7: [['10', '11'], ['12'], ['13', '14']] };
  expect((await read()).items.map((x) => [x.key, x.since])).toEqual([
    ['AC-1', '2030-01-05T15:00:00.000Z'],
    ['AC-2', '2029-12-20T14:00:00.000Z'],
    ['AC-3', '2030-01-07T15:00:00.000Z'],
  ]);

  // A search that cuts the history: it asks for the last page, once while the task does not change.
  fake.changes = 1;
  fake.requests = [];
  expect((await read()).items[0]!.since).toBe('2030-01-05T15:00:00.000Z');
  expect(fake.requests.filter((request) => request.includes('/changelog'))).toEqual([
    'GET /ex/jira/cloud-1/rest/api/3/issue/AC-1/changelog?startAt=0&maxResults=100',
    'GET /ex/jira/cloud-1/rest/api/3/issue/AC-3/changelog?startAt=0&maxResults=100',
  ]);
  expect(memory.since.size).toBe(2);
  fake.requests = [];
  await read();
  expect(fake.requests.filter((request) => request.includes('/changelog'))).toEqual([]);
});

it('does not count a move that was undone right after', async () => {
  const ON_BOARD = { ...NOW, boardId: 7 };
  const came = { created: '2030-01-05T10:00:00.000-0500', from: '12', to: '13' };
  const there = { created: '2030-01-08T10:00:00.000-0500', from: '13', to: '12' };
  const { read } = await start([
    // Moved and undone twenty seconds later: still five days.
    { key: 'AC-1', title: 'Deshecha', statusId: '13', sprints: [ON_BOARD], history: [came, there, { created: '2030-01-08T10:00:20.000-0500', from: '12', to: '13' }] },
    // Brought back five minutes later: that is a move of its own.
    { key: 'AC-2', title: 'Vuelta después', statusId: '13', sprints: [ON_BOARD], history: [came, there, { created: '2030-01-08T10:05:00.000-0500', from: '12', to: '13' }] },
    // Brought back by someone else.
    { key: 'AC-3', title: 'Vuelta de otro', statusId: '13', sprints: [ON_BOARD], history: [came, there, { created: '2030-01-08T10:00:20.000-0500', from: '12', to: '13', who: 'acc-2' }] },
  ]);
  fake.boards = { 7: [['10', '11'], ['12'], ['13', '14']] };
  expect((await read()).items.map((x) => [x.key, x.since])).toEqual([
    ['AC-1', '2030-01-05T15:00:00.000Z'],
    ['AC-2', '2030-01-08T15:05:00.000Z'],
    ['AC-3', '2030-01-08T15:00:20.000Z'],
  ]);
});

it('gives the pull request that says the most, and only asks again when it changes', async () => {
  const { read } = await start([
    { key: 'AC-1', title: 'Con dos', prs: [{ id: '#210', status: 'MERGED', lastUpdate: '2030-01-09T10:00:00.000-0500' }, { id: '#214', status: 'OPEN', lastUpdate: '2030-01-08T10:00:00.000-0500' }] },
    { key: 'AC-2', title: 'Integrada', prs: [{ id: '#211', status: 'MERGED', url: 'http://inseguro.example.com/pull/211' }] },
    { key: 'AC-3', title: 'Con rama', branch: true },
    { key: 'AC-4', title: 'Sin nada' },
  ]);
  const codes = async () => (await read()).items.map((x) => x.code);
  expect(await codes()).toEqual([
    { pr: { number: 214, state: 'open', url: 'https://github.com/acme/web/pull/214' }, branch: false },
    { pr: { number: 211, state: 'merged', url: null }, branch: false },
    { pr: null, branch: true },
    null,
  ]);
  expect(fake.requests.filter((request) => request.includes('dev-status'))).toHaveLength(2);
  expect(fake.requests.some((request) => request.includes(DEV))).toBe(true);
  fake.requests = [];
  await codes();
  expect(fake.requests.filter((request) => request.includes('dev-status'))).toHaveLength(0);
});

it('without the detail of the pull request, says its state without a number, and asks again later', async () => {
  const { read } = await start([{ key: 'AC-1', title: 'a', prs: [{ id: '#7', status: 'OPEN' }] }]);
  fake.devDown = true;
  expect((await read()).items[0]!.code).toEqual({ pr: { number: null, state: 'open', url: null }, branch: false });
  fake.devDown = false;
  expect((await read()).items[0]!.code?.pr?.number).toBe(7);
  // A site without the panel reads the same.
  fake.dev = false;
  expect((await read()).items[0]!.code).toBeNull();
});
