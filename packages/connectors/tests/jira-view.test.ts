import { afterEach, expect, it } from 'vitest';
import { filesByName, findJiraIssues, jiraCloudId, JiraError, jiraDoc, readJiraComments, readJiraFile, readJiraFiles, readJiraIssue, readJiraTargets, type JiraAccess } from '../src/index.ts';
import { adf, FAKE, fakeJira, THUMB_BYTES, type FakeIssue } from './fake-jira.ts';

let fake: Awaited<ReturnType<typeof fakeJira>>;
afterEach(() => fake?.close());

const TODO = { id: '1', name: 'Por hacer', state: 'new' } as const;
const DOING = { id: '3', name: 'En curso', state: 'indeterminate' } as const;
const REVIEW = { id: '5', name: 'En revisión', state: 'indeterminate' } as const;
const DONE = { id: '9', name: 'Listo', state: 'done' } as const;
const PICTURE = Buffer.from('una imagen de prueba');

const issue = (more: Partial<FakeIssue> = {}): FakeIssue => ({
  key: 'AC-1',
  title: 'Pagos en cuotas',
  state: 'new',
  status: 'Por hacer',
  statusId: '1',
  description: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Ver la captura' }] }, { type: 'mediaSingle', content: [{ type: 'media', attrs: { id: 'x', alt: 'captura.png' } }] }] },
  files: [
    { id: '10001', filename: 'captura.png', mimeType: 'image/png', content: PICTURE },
    { id: '10002', filename: 'informe.pdf', mimeType: 'application/pdf', size: 5_000_000 },
  ],
  comments: Array.from({ length: 35 }, (_, i) => ({ id: String(100 + i), author: 'Ana', body: adf(`Comentario ${i + 1}`) })),
  transitions: [
    { id: '41', to: DONE, required: true },
    { id: '21', to: REVIEW },
    { id: '11', to: DOING },
    { id: '31', to: TODO, hasScreen: true },
  ],
  ...more,
});

const start = async (issues: FakeIssue[]): Promise<JiraAccess> => {
  fake = await fakeJira(issues);
  return { ...FAKE, cloud_id: await jiraCloudId(FAKE.site, fake.hosts) };
};
const problem = (promise: Promise<unknown>) =>
  promise.then(
    () => 'no error',
    (error: unknown) => (error instanceof JiraError ? `${error.problem}${error.seconds ? ` ${error.seconds}` : ''}` : String(error)),
  );

it('reads an open task as it is now, with only reads', async () => {
  const access = await start([issue()]);
  const view = await readJiraIssue(access, 'AC-1', [['1'], ['3'], ['5'], ['9']], fake.hosts);
  expect(view).toMatchObject({ key: 'AC-1', url: 'https://acme.atlassian.net/browse/AC-1', title: 'Pagos en cuotas', status: { id: '1', name: 'Por hacer', category: 'todo' }, parent_key: null });
  // In the order of the columns, and what asks for data is moved in Jira.
  expect(view.targets.map((x) => [x.transition, x.name, x.category, x.in_jira])).toEqual([['31', 'Por hacer', 'todo', true], ['11', 'En curso', 'doing', false], ['21', 'En revisión', 'doing', false], ['41', 'Listo', 'done', true]]);
  expect(view.description).toEqual([{ type: 'paragraph', content: [{ type: 'text', text: 'Ver la captura' }] }, { type: 'image', name: 'captura.png', attachment: '10001' }]);
  expect(view.files.map((x) => [x.id, x.name, x.mime, x.size, x.image, x.author])).toEqual([['10001', 'captura.png', 'image/png', PICTURE.length, true, 'Ana'], ['10002', 'informe.pdf', 'application/pdf', 5_000_000, false, 'Ana']]);
  expect(view.comments.comments.map((x) => x.body)).toContainEqual([{ type: 'paragraph', content: [{ type: 'text', text: 'Comentario 35' }] }]);
  expect(view.comments).toMatchObject({ total: 35, next: 30, comments: { length: 30, 0: { id: '134' } } });
  expect(fake.requests.every((x) => x.startsWith('GET '))).toBe(true);
});

it('keeps the order of Jira when the columns are not known', async () => {
  const access = await start([issue()]);
  expect((await readJiraTargets(access, 'AC-1', null, fake.hosts)).map((x) => x.transition)).toEqual(['41', '21', '11', '31']);
  expect((await readJiraTargets(access, 'AC-1', [['5']], fake.hosts)).map((x) => x.transition)).toEqual(['21', '41', '11', '31']);
});

it('counts a target by its column: Avanzado, En Dev and Listo para Prod are started, even if Jira calls them to do', async () => {
  const ADVANCED = { id: '20', name: 'Avanzado', state: 'new' } as const;
  const DEV = { id: '21', name: 'En Dev', state: 'new' } as const;
  const PROD = { id: '22', name: 'Listo para Prod', state: 'new' } as const;
  const FINISHED = { id: '23', name: 'Finalizada', state: 'done' } as const;
  const transitions = [TODO, DOING, ADVANCED, DEV, PROD, FINISHED].map((to, i) => ({ id: String(60 + i), to }));
  const access = await start([issue({ transitions })]);
  const columns = [['1'], ['3'], ['20'], ['21'], ['22'], ['23']];
  const targets = await readJiraTargets(access, 'AC-1', columns, fake.hosts);
  expect(targets.map((x) => [x.name, x.category])).toEqual([['Por hacer', 'todo'], ['En curso', 'doing'], ['Avanzado', 'doing'], ['En Dev', 'doing'], ['Listo para Prod', 'doing'], ['Finalizada', 'done']]);
  // Without the columns, what Jira says.
  expect((await readJiraTargets(access, 'AC-1', null, fake.hosts)).find((x) => x.name === 'En Dev')!.category).toBe('todo');
});

it('pages the comments back to the first one', async () => {
  const access = await start([issue()]);
  const page = await readJiraComments(access, 'AC-1', 30, filesByName([]), fake.hosts);
  expect(page).toMatchObject({ total: 35, next: null });
  expect(page.comments.map((x) => x.id)).toEqual(['104', '103', '102', '101', '100']);
  expect(fake.requests.at(-1)).toContain('orderBy=-created&startAt=30&maxResults=30');
});

it('waits once for a short wait, and says the long ones, a missing task and a rejected key', async () => {
  const access = await start([issue()]);
  fake.fail.transitions = { status: 429, retryAfter: '0', times: 1 };
  expect(await readJiraTargets(access, 'AC-1', null, fake.hosts)).toHaveLength(4);
  fake.fail.transitions = { status: 429, retryAfter: '30' };
  expect(await problem(readJiraTargets(access, 'AC-1', null, fake.hosts))).toBe('wait 30');
  delete fake.fail.transitions;
  expect(await problem(readJiraIssue(access, 'AC-404', null, fake.hosts))).toBe('missing');
  expect(await problem(readJiraIssue(access, 'no es una clave', null, fake.hosts))).toBe('missing');
  expect(await problem(readJiraFiles({ ...access, token: 'otra-llave-1234' }, 'AC-1', fake.hosts))).toBe('key');
  fake.fail.comment = { status: 500 };
  expect(await problem(readJiraIssue(access, 'AC-1', null, fake.hosts))).toBe('down');
});

it('asks Jira for the bytes right there, and never follows it elsewhere', async () => {
  const access = await start([issue()]);
  const whole = await readJiraFile(access, '10001', 'view', undefined, fake.hosts);
  expect(Buffer.from(await whole.arrayBuffer())).toEqual(PICTURE);
  const part = await readJiraFile(access, '10001', 'save', 'bytes=4-9', fake.hosts);
  expect([part.status, Buffer.from(await part.arrayBuffer()).toString()]).toEqual([206, 'imagen']);
  const thumb = await readJiraFile(access, '10001', 'thumb', 'bytes=0-1', fake.hosts);
  expect(Buffer.from(await thumb.arrayBuffer())).toEqual(THUMB_BYTES);
  expect(fake.requests.filter((x) => x.includes('/attachment/'))).toEqual([
    'GET /ex/jira/cloud-1/rest/api/3/attachment/content/10001?redirect=false',
    'GET /ex/jira/cloud-1/rest/api/3/attachment/content/10001?redirect=false',
    'GET /ex/jira/cloud-1/rest/api/3/attachment/thumbnail/10001?redirect=false&width=480&height=480',
  ]);
  fake.redirectFiles = true;
  expect(await problem(readJiraFile(access, '10001', 'view', undefined, fake.hosts))).toBe('down');
  expect(await problem(readJiraFile(access, '../10001', 'view', undefined, fake.hosts))).toBe('missing');
});

it('reduces the text of Jira to known pieces, and nothing that runs', () => {
  const files = filesByName([
    { id: '1', name: 'a.png' },
    { id: '2', name: 'doble.png' },
    { id: '3', name: 'doble.png' },
  ]);
  const doc = {
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'hola', marks: [{ type: 'strong' }, { type: 'link', attrs: { href: 'javascript:alert(1)' } }] }, { type: 'mention', attrs: { text: '@Ana' } }, { type: 'hardBreak' }, { type: 'text', text: 'web', marks: [{ type: 'link', attrs: { href: 'https://example.com' } }] }] },
      { type: 'panel', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'dentro' }] }] },
      { type: 'mediaGroup', content: [{ type: 'media', attrs: { alt: 'doble.png' } }, { type: 'media', attrs: { alt: 'otra.png' } }, { type: 'media', attrs: { alt: 'a.png' } }] },
      { type: 'codeBlock', content: [{ type: 'text', text: '<script>x</script>' }] },
      { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'uno' }] }] }] },
    ],
  };
  expect(jiraDoc(doc, files)).toEqual([
    { type: 'paragraph', content: [{ type: 'text', text: 'hola', bold: true }, { type: 'mention', text: 'Ana' }, { type: 'break' }, { type: 'text', text: 'web', link: 'https://example.com' }] },
    { type: 'unknown' },
    { type: 'image', name: 'doble.png', attachment: null },
    { type: 'image', name: 'otra.png', attachment: null },
    { type: 'image', name: 'a.png', attachment: '1' },
    { type: 'code', text: '<script>x</script>' },
    { type: 'list', ordered: false, items: [[{ type: 'paragraph', content: [{ type: 'text', text: 'uno' }] }]] },
  ]);
  expect(jiraDoc({ type: 'paragraph' }, files)).toEqual([]);
  expect(jiraDoc('texto', files)).toEqual([]);
  let deep: object = { type: 'paragraph', content: [{ type: 'text', text: 'abajo' }] };
  for (let i = 0; i < 40; i++) deep = { type: 'blockquote', content: [deep] };
  expect(JSON.stringify(jiraDoc({ type: 'doc', content: [deep] }, files))).toContain('"unknown"');
});

it('finds tasks of Jira by their words, with one read and what JQL would take for an operator left out', async () => {
  const access = await start([
    issue({ key: 'AC-1', title: 'Permisos de lectura para auditoría' }),
    issue({ key: 'AC-2', title: 'Informe de permisos', state: 'done', status: 'Listo', type: 'Error' }),
    issue({ key: 'AC-3', title: 'Pagos en cuotas', other: true }),
  ]);
  const found = await findJiraIssues(access, 'permisos', fake.hosts);
  expect(found.map((x) => [x.key, x.category, x.type.kind])).toEqual([
    ['AC-1', 'todo', 'task'],
    ['AC-2', 'done', 'bug'],
  ]);
  expect(found[0]!.url).toBe(`https://${FAKE.site}.atlassian.net/browse/AC-1`);
  // Someone else's task is found too: the search is not only his list.
  expect((await findJiraIssues(access, 'cuotas', fake.hosts)).map((x) => x.key)).toEqual(['AC-3']);
  // Quotes and operators do not reach the JQL.
  expect(await findJiraIssues(access, 'pagos" OR key = "AC-1', fake.hosts)).toEqual([]);
  expect(new URLSearchParams(fake.requests.at(-1)!.split('?')[1]).get('jql')).toBe('text ~ "pagos OR key = AC 1" ORDER BY updated DESC');
  expect(await findJiraIssues(access, '"', fake.hosts)).toEqual([]);
  expect(fake.requests.every((x) => x.startsWith('GET '))).toBe(true);
});
