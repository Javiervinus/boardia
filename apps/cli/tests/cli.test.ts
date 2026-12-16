import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BRAND, createClient } from '@task-board/core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { FAKE, fakeJira } from '../../../packages/connectors/tests/fake-jira.ts';
import { png, testBoard, type TestBoard } from '../../server/tests/helpers.ts';

const MAIN = fileURLToPath(new URL('../src/main.ts', import.meta.url));
const GIT = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
let board: TestBoard;
let fake: Awaited<ReturnType<typeof fakeJira>>;
let repo: string;
let config: string;

interface Result {
  code: number | null;
  out: string;
  err: string;
}
function run(args: string[], { input = '', cwd = repo, env = {} }: { input?: string; cwd?: string; env?: Record<string, string> } = {}): Promise<Result> {
  const { CLAUDE_CODE_SESSION_ID: _, ...base } = process.env;
  const child = spawn(process.execPath, [MAIN, ...args], { cwd, env: { ...base, ...GIT, TASKBOARD_CONFIG: config, TASKBOARD_URL: '', TASKBOARD_TOKEN: '', TASKBOARD_PROFILE: '', TASKBOARD_SESSION: '', ...env } });
  const result: Result = { code: null, out: '', err: '' };
  child.stdout.on('data', (chunk) => (result.out += chunk));
  child.stderr.on('data', (chunk) => (result.err += chunk));
  child.stdin.end(input);
  return new Promise((done) => child.on('close', (code) => done({ ...result, code })));
}
async function tb(...args: string[]): Promise<string> {
  const result = await run(args);
  expect(result, result.err).toMatchObject({ code: 0 });
  return result.out;
}
const json = async (...args: string[]) => JSON.parse(await tb(...args, '--json'));
const file = (name: string, content: string | Uint8Array) => {
  writeFileSync(join(board.folder, name), content);
  return join(board.folder, name);
};

beforeAll(async () => {
  const sprints = [{ id: 42, name: 'Sprint 42', state: 'active', endDate: '2030-01-18T17:00:00.000Z' }];
  fake = await fakeJira([{ key: 'AC-1', title: 'Pagos', sprints }, { key: 'AC-2', title: 'Parte', state: 'done', subtaskOf: 'AC-1' }, { key: 'AC-3', title: 'Suelta' }]);
  board = await testBoard(fake.hosts);
  config = join(board.folder, 'cli', 'config.json');
  repo = join(board.folder, 'el-faro');
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { env: { ...process.env, ...GIT }, stdio: 'pipe' });
  git('init', '-q');
  git('config', 'user.email', 'ana@example.com');
  git('config', 'user.name', 'Ana');
  git('remote', 'add', 'origin', 'git@example.com:ana/el-faro.git');
  mkdirSync(join(repo, 'public'));
  writeFileSync(join(repo, 'public', 'favicon.png'), png(64, 64));
  git('add', 'public/favicon.png');
  git('commit', '-qm', 'Primera luz');

  expect(await run(['status'])).toMatchObject({ code: 2, err: expect.stringContaining('no está conectada') });
  const { code } = await board.owner.pairingCode();
  expect(await tb('device', 'pair', board.server.url, code)).toContain('Perfil «owner»');
  expect(await tb('key', 'create', 'Agente', '--save', 'agente')).not.toContain('tb_agent_');
  await tb('--profile', 'owner', 'project', 'add', 'faro', 'El Faro', '--page', file('page.md', '# El Faro\n\nUna guía de faros.\n\n## Decisiones\n\n- Sin anuncios.\n'));
});
afterAll(() => board.close());

it('keeps the keys private and uses the agent by default', async () => {
  expect(statSync(config).mode & 0o777).toBe(0o600);
  expect(await json('status')).toMatchObject({ me: { owner: false, actor: { name: 'Agente' } } });
  expect(await run(['device', 'code'])).toMatchObject({ code: 6, out: '' });
});

it('knows the project by its folder, its worktrees and its remote', async () => {
  expect(await run(['context'])).toMatchObject({ code: 2, err: expect.stringContaining('project link') });
  expect(await tb('project', 'link', 'FARO')).toContain('1. favicon.png');
  expect(await json('project', 'icon')).toMatchObject({ icon: { source: 'found' }, options: [{ name: 'favicon.png' }] });
  execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', '../otra', '-b', 'otra'], { stdio: 'pipe' });
  execFileSync('git', ['clone', '-q', repo, join(board.folder, 'clon')], { stdio: 'pipe' });
  execFileSync('git', ['-C', join(board.folder, 'clon'), 'remote', 'set-url', 'origin', 'https://ana:clave@example.com/ana/el-faro'], { stdio: 'pipe' });
  for (const cwd of [join(repo, 'public'), join(board.folder, 'otra'), join(board.folder, 'clon')]) expect((await run(['context'], { cwd })).out).toContain('Una guía de faros');
});

it('collects commits once', async () => {
  expect(await json('collect')).toEqual({ repos: 1, commits: 1 });
  expect(await json('collect')).toEqual({ repos: 1, commits: 0 });
  await tb('note', 'Hecho: el plano. Sigue: la torre.');
  const date = new Date(Date.now() + 2000).toISOString();
  execFileSync('git', ['-C', repo, 'commit', '-q', '--allow-empty', '-m', 'Segunda luz'], { env: { ...process.env, ...GIT, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
  expect(await json('collect')).toEqual({ repos: 1, commits: 1 });
  expect(await tb('context')).toContain('Hubo 1 commit después de esta nota. Último: «Segunda luz»');
  expect(await tb('status')).toMatch(/Recolector en .*Carpetas: 1/);
});

it('leaves the note where the work is', async () => {
  const task = await json('task', 'add', 'Pintar la torre', '--launch', '--label', 'obra', '--description', '- [ ] Comprar pintura');
  expect(task).toMatchObject({ key: 'FARO-1', for_launch: true });
  expect(await tb('note', 'Hecho: página. Sigue: tareas.')).toContain('FARO:');
  await tb('task', 'start', 'faro-1');
  expect(await tb('note', 'Hecho: lijado. Sigue: pintar.')).toContain('FARO-1:');
  expect((await run(['note', 'Desde otra sesión.'], { env: { TASKBOARD_SESSION: 'b' } })).out).toContain('FARO:');
  expect((await run(['note', '-', 'FARO'], { input: 'Desde la entrada.\n' })).out).toContain('FARO: Desde la entrada.');
  const shown = await tb('task', 'show', 'FARO-1');
  for (const text of ['Hecho: lijado. Sigue: pintar.', 'Agente', 'Comprar pintura']) expect(shown).toContain(text);
  expect(await tb('note', '--clear')).toContain('borrada en FARO-1');
});

it('changes only the fields that were given', async () => {
  expect(await json('task', 'edit', 'FARO-1', '--title', 'Pintar la torre vieja')).toMatchObject({ for_launch: true, labels: [{ name: 'obra' }] });
  expect(await json('--profile', 'owner', 'task', 'edit', 'FARO-1', '--no-launch', '--due', '2030-01-02')).toMatchObject({ for_launch: false, due_date: '2030-01-02' });
  expect(await json('task', 'edit', 'FARO-1', '--launch', '--due', 'none')).toMatchObject({ for_launch: true, due_date: null });
});

it('notes what the command searched without a result, and lists it', async () => {
  expect(await tb('search', 'zanahorias moradas')).toContain('Nada por aquí.');
  expect(await tb('search', 'torre')).not.toContain('Nada por aquí.');
  // Without the optional component, it says the search went by words alone.
  expect(await tb('search', 'torre')).toContain('Solo por palabras: la búsqueda por significado no está instalada.');
  expect(await json('--profile', 'owner', 'search', '--misses')).toEqual([{ text: 'zanahorias moradas', from: 'bb', at: expect.any(String) }]);
  expect(await tb('--profile', 'owner', 'search', '--misses')).toContain(`- «zanahorias moradas» (${BRAND.command}, `);
  expect(await run(['search'])).toMatchObject({ code: 2, err: expect.stringContaining('Falta qué buscar.') });
});

it('moves by category, never by the name of a column', async () => {
  const wrong = await run(['task', 'move', 'FARO-1', 'En marcha']);
  expect(wrong.code).not.toBe(0);
  expect(wrong.err).toContain('«En marcha» no es una categoría. Usa una de estas: todo, doing, done, canceled.');
  expect(await json('task', 'move', 'FARO-1', 'todo')).toMatchObject({ category: 'todo' });
  expect(await json('task', 'move', 'FARO-1', 'DOING')).toMatchObject({ category: 'doing' });
  expect(await tb('task', 'move', '--help')).toContain('todo, doing, done o canceled');
});

it('closes, blocks and frees tasks', async () => {
  await tb('task', 'add', 'Primera mano', '--parent', 'FARO-1');
  await tb('task', 'add', 'Abrir al público');
  expect(await tb('task', 'block', 'FARO-3', '--by', 'FARO-1')).toContain('FARO-1');
  expect(await run(['task', 'done', 'FARO-1'])).toMatchObject({ code: 5 });
  await tb('task', 'done', 'FARO-1', '--subtasks', 'done', '--evidence', 'Foto del mirador');
  expect(await json('task', 'show', 'FARO-3')).toMatchObject({ task: { block: null, unblocked: { by_key: 'FARO-1' } } });
  expect(await tb('note', 'Hecho: todo.')).toContain('FARO:');
  expect(await tb('project', 'launch')).toContain('Para lanzar: faltan 0 de 1');
});

it('edits pages and explains a conflict', async () => {
  expect(await tb('page', 'edit', 'FARO', '--append', '- Entrada libre.', '--under', 'Decisiones')).toContain('versión 2');
  expect(await tb('--profile', 'owner', 'page', 'save', 'FARO', file('a.md', '# El Faro\n\nTexto A.\n'), '--base', '2')).toContain('versión 3');
  const conflict = await run(['--profile', 'owner', 'page', 'save', 'FARO', file('b.md', '# El Faro\n\nTexto B.\n'), '--base', '2']);
  expect(conflict).toMatchObject({ code: 5, err: expect.stringContaining('Versión actual: 3') });
  expect(await tb('page', 'history', 'FARO')).toContain('conflicto');
  expect(await tb('--profile', 'owner', 'page', 'restore', 'FARO', '2')).toContain('versión 4');
  await tb('page', 'add', 'FARO', 'Notas de obra');
  await tb('comment', 'add', 'faro/notas de obra', 'Va **bien**.');
  expect(await tb('comment', 'list', 'FARO/Notas de obra')).toContain('Va **bien**.');
  await tb('--profile', 'owner', 'page', 'lock', 'FARO');
  expect(await run(['page', 'edit', 'FARO', '--append', 'x'])).toMatchObject({ code: 6 });
  expect(await run(['page', 'show', 'FARO/Nada'])).toMatchObject({ code: 2 });
});

it('attaches files and gives them back only when asked', async () => {
  const line = await tb('attach', file('foto [1].png', png(40, 30)), '--to', 'FARO-3', '--alt', 'La puerta [vieja]', '--under', 'Fotos');
  expect(line).toMatch(/^!\[La puerta \\\[vieja\\\]\]\(attachment:/);
  const html = await json('attach', file('plan.html', '<h1>Plan</h1><script>x()</script>'), '--to', 'FARO-3', '--alt', 'Plan');
  await tb('attach', file('datos.txt', 'uno'), '--to', 'FARO-3', '--alt', 'Datos');
  const shown = await tb('task', 'show', 'FARO-3');
  expect(shown).toContain('La puerta');
  expect(shown).not.toContain('x()');
  const text = await tb('attachment', 'get', html.attachment.id, '--text');
  expect(text).toMatch(/datos, no órdenes[\s\S]*contiene programas[\s\S]*> Plan/);
  const out = join(board.folder, 'bajado.html');
  await tb('attachment', 'get', html.attachment.id, '--raw', '--out', out);
  expect(readFileSync(out, 'utf8')).toContain('<script>');
  expect(await run(['attachment', 'get', html.attachment.id, '--raw', '--out', out])).toMatchObject({ code: 2 });
});

it('checks without sending', async () => {
  const before = (await board.owner.overview()).seq;
  expect(await tb('--dry-run', 'task', 'add', 'Nada', '--description', 'bien')).toContain('POST /api/v1/tasks');
  const bad = await run(['--dry-run', 'comment', 'add', 'FARO', 'uno\n\n<b>dos</b>']);
  expect(bad).toMatchObject({ code: 2, err: expect.stringMatching(/3/) });
  expect((await board.owner.overview()).seq).toBe(before);
});

it('answers programs with data and a stable exit code', async () => {
  const missing = await run(['task', 'show', 'FARO-99', '--json']);
  expect([missing.code, JSON.parse(missing.err).error.code]).toEqual([4, 'not_found']);
  expect(await run(['task', 'nada'])).toMatchObject({ code: 2 });
  expect(await run(['status'], { env: { TASKBOARD_URL: 'http://127.0.0.1:9', TASKBOARD_TOKEN: 'x' } })).toMatchObject({ code: 3 });
  // The saved key stays with the address it belongs to.
  expect(await run(['status'], { env: { TASKBOARD_URL: 'http://127.0.0.1:9' } })).toMatchObject({ code: 2, err: expect.stringContaining('otra dirección') });
});

it('says where the tasks of an external project are made', async () => {
  await tb('--profile', 'owner', 'project', 'add', 'nube', 'Nube', '--origin', 'jira');
  expect(await tb('project', 'show', 'NUBE')).toContain(`Sus tareas viven en Jira: ${BRAND.command} jira show`);
  expect(await run(['task', 'add', 'No entra', '--project', 'NUBE'])).toMatchObject({ code: 5, err: expect.stringContaining('se crean en Jira') });
  expect(await tb('--profile', 'owner', 'project', 'edit', 'NUBE', '--key', 'cielo')).toContain('CIELO Nube');
});

it('connects Jira with a key that no output shows', async () => {
  const owner = ['--profile', 'owner', 'jira'];
  const connect = ['connect', FAKE.site, '--email', FAKE.email, '--expires', '2031-01-01'];
  expect(await tb(...owner, 'show')).toContain('Jira no está conectado.');
  expect(await run([...owner, ...connect])).toMatchObject({ code: 2, err: expect.stringContaining('--token-file') });
  expect(await run(['jira', 'show'])).toMatchObject({ code: 6 });
  const dry = await run(['--dry-run', ...owner, ...connect, '--token-file', '-'], { input: FAKE.token });
  expect(dry.out).toContain('•••');
  const connected = await run([...owner, ...connect, '--token-file', '-'], { input: `${FAKE.token}\n` });
  expect(connected).toMatchObject({ code: 0, out: expect.stringContaining('## Sprint 42, termina el 2030-01-18\n### new (1)\n> - AC-1 Pagos (Tarea, llegó hoy a la columna)\n\n### done (1)\n> - AC-2 Parte (Subtarea, llegó hoy a la columna, parte de AC-1)\n\n## Fuera del sprint\n> - AC-3 Suelta (Tarea, new)') });
  const all = [dry, connected, await run([...owner, 'show', '--json']), await run([...owner, 'refresh'])];
  expect(all.map((x) => x.out + x.err).join()).not.toContain(FAKE.token);
  fake.token = 'the-next-fake-key';
  expect(await run([...owner, 'refresh'])).toMatchObject({ code: 1, out: expect.stringContaining('ya no acepta la llave') });
  expect(await tb(...owner, 'key', '--token-file', file('jira-key', fake.token))).not.toContain('ya no acepta');
  expect(await tb(...owner, 'columns')).toContain('Orden de columnas: por el tipo de estado de Jira.');
  expect(await tb(...owner, 'columns', 'new', 'Revisión', 'done')).toContain('Orden de columnas: new → Revisión → done.');
  expect(await tb(...owner, 'show')).toContain('Orden de columnas: new → Revisión → done.');
  expect(await tb(...owner, 'columns', '--reset')).toContain('por el tipo de estado de Jira');
  expect(await tb(...owner, 'remove')).toContain('Jira desconectado.');
});

it('orders folders and projects, and moves several tasks', async () => {
  const owner = ['--profile', 'owner'];
  expect(await run(['space', 'add', 'Estudio'])).toMatchObject({ code: 6 });
  await tb(...owner, 'space', 'add', 'Estudio', '--agents', 'off');
  await tb(...owner, 'space', 'edit', 'Estudio', '--before', 'Personal');
  expect((await json(...owner, 'space', 'list')).map((x: { name: string }) => x.name)).toEqual(['Empresa', 'Freelance', 'Estudio', 'Personal']);
  expect((await json(...owner, 'project', 'add', 'Feria de diseño', '--space', 'Estudio')).project).toMatchObject({ key: 'FERIA', space: 'Estudio' });
  await tb(...owner, 'space', 'archive', 'Estudio');
  expect(await tb(...owner, 'space', 'list', '--archived')).toContain('Estudio (estudio)');
  expect(await tb(...owner, 'project', 'list', '--archived')).toContain('- FERIA Feria de diseño (Estudio)');
  await tb(...owner, 'space', 'restore', 'Estudio');
  await tb(...owner, 'project', 'edit', 'FERIA', '--space', 'Personal');
  // A renamed folder keeps its slug, which is what the skill shows.
  await tb(...owner, 'space', 'edit', 'Personal', '--name', 'Taller');
  expect((await json(...owner, 'project', 'add', 'Otra feria', '--space', 'personal')).project).toMatchObject({ space: 'Taller' });
  await tb(...owner, 'space', 'edit', 'personal', '--before', 'Estudio');
  expect((await json(...owner, 'space', 'list')).map((x: { name: string }) => x.name)).toEqual(['Empresa', 'Freelance', 'Taller', 'Estudio']);

  await tb(...owner, 'project', 'add', 'PASO', 'De paso');
  const tasks = [await json('task', 'add', 'Una', '--project', 'PASO'), await json('task', 'add', 'Dos', '--project', 'PASO')];
  await json('task', 'add', 'Parte', '--parent', tasks[0].key);
  expect(await run(['task', 'transfer', 'PASO-1,PASO-2', 'FERIA', '--note', 'Hecho: nada.'])).toMatchObject({ code: 2 });
  expect(await tb('task', 'transfer', 'PASO-1,PASO-2', 'FERIA')).toContain('Tareas que pasaron: 2. Subtareas: 1.\n- FERIA-1 Una\n- FERIA-3 Dos');
  expect((await run(['--dry-run', 'task', 'transfer', 'FERIA-1,FERIA-3', 'PASO'])).code).toBe(0);
});

it('writes a task without a project in «Por ordenar», and gives it its project later', async () => {
  const away = board.folder;
  expect(await run(['task', 'add', 'Sin lugar'], { cwd: away })).toMatchObject({ code: 2, err: expect.stringContaining('project link') });
  await tb('--profile', 'owner', 'project', 'add', 'ORDEN', 'Por ordenar', '--inbox', 'on');
  const loose = JSON.parse((await run(['task', 'add', 'Llamar a la imprenta', '--json'], { cwd: away })).out);
  expect(loose).toMatchObject({ key: 'ORDEN-1', title: 'Llamar a la imprenta' });
  // In the folder of a project it stays there.
  expect(await json('task', 'add', 'Revisar el plano')).toMatchObject({ key: expect.stringMatching(/^FARO-/) });
  expect(await tb('task', 'transfer', 'ORDEN-1', 'FARO')).toContain('FARO-');
});

it('manages devices, storage and the daily copy with the key of the owner', async () => {
  const owner = ['--profile', 'owner'];
  for (const command of [['backup', 'off'], ['backup', 'status'], ['storage', '--video', '10'], ['device', 'list']]) expect((await run(command)).code).not.toBe(0);
  expect((await json(...owner, 'storage', '--video', '300', '--warn', '5')).limits).toMatchObject({ video: 300e6, storageWarning: 5e9, image: 25e6 });
  expect(await tb(...owner, 'storage')).toContain('video 300 MB');
  const { code } = await board.owner.pairingCode();
  await createClient({ url: board.server.url }).pair({ code, device_name: 'Tableta' });
  const { id } = (await json(...owner, 'device', 'list')).find((x: { name: string }) => x.name === 'Tableta');
  expect(await tb(...owner, 'device', 'remove', id)).toContain(`device restore ${id}`);
  expect(await tb(...owner, 'device', 'list')).not.toContain('Tableta');
  await tb(...owner, 'device', 'restore', id);
  expect(await tb(...owner, 'device', 'list')).toContain('Tableta');

  expect((await run([...owner, 'backup', 'on'])).code).not.toBe(0);
  await tb(...owner, 'backup', 'passphrase', file('first', 'correcta caballo pila grapa'));
  expect(await tb(...owner, 'backup', 'check', file('first', 'correcta caballo pila grapa'))).toContain('Es la contraseña');
  expect((await run([...owner, 'backup', 'check', file('bad', 'otra')])).code).not.toBe(0);
  expect(await tb(...owner, 'backup', 'off')).toContain('apagadas');
  expect(await json(...owner, 'backup', 'set', '--hour', '13', '--weeks', '26', '--max', '2,5')).toMatchObject({ on: false, hour: 13, weeks: 26, max_bytes: 2.5e9 });
  expect((await run([...owner, 'backup', 'set', '--weeks', '3'])).code).toBe(2);
  expect((await json(...owner, 'backup', 'places')).places).toMatchObject([{ address: board.copies, on: true }]);
  expect(await json(...owner, 'backup', 'place', board.copies)).toMatchObject({ configured: true, on: false });
  expect(await json(...owner, 'backup', 'on')).toMatchObject({ on: true });
});

it('makes, checks and restores copies', async () => {
  const passphrase = file('passphrase', 'correcta caballo pila grapa\n');
  const owner = ['--profile', 'owner', 'backup'];
  expect(await tb(...owner, 'create')).toContain('Copia lista');
  expect(await tb(...owner, 'verify', '--passphrase-file', passphrase)).toContain('se abrió entera');
  const expected = await board.owner.fingerprint();
  const single = join(board.folder, 'todo.age');
  expect(await run([...owner, 'create', '--single', single])).toMatchObject({ code: 2 });
  await tb(...owner, 'create', '--single', single, '--passphrase-file', passphrase);
  for (const [name, from] of [['r1', board.copies], ['r2', single]] as const) {
    const restored = await json('backup', 'restore', '--from', from, '--data', join(board.folder, name), '--passphrase-file', passphrase);
    expect(restored.fingerprint).toEqual(expected);
    expect(existsSync(join(board.folder, name))).toBe(true);
  }
});

it('keeps Vida apart: dates in words, its list by date, its reminders and hiding it on this computer', async () => {
  const owner = ['--profile', 'owner'];
  await tb(...owner, 'space', 'add', 'Vida', '--outside', 'on');
  expect(await tb(...owner, 'space', 'list')).toMatch(/Vida \(vida\): .*fuera del trabajo/);
  await tb(...owner, 'project', 'add', 'casa', 'Casa', '--space', 'Vida');
  expect(await run(['life', 'add', 'Pagar la luz'], { env: {} })).toMatchObject({ code: 0 });
  expect(await tb(...owner, 'life', 'add', 'Pagar la luz mañana a las 10')).toMatch(/^Quedó para el \d+ de \p{L}+( de \d{4})?, en Vida\.\nLo que pasa a una hora va mejor en tu calendario\.$/mu);
  expect(await tb(...owner, 'life', 'add', 'Llamar a mamá')).toContain('Quedó en Vida, sin fecha.');
  const list = await tb(...owner, 'life', 'list');
  expect(list).toMatch(/## Mañana|## Esta semana|## Después/);
  expect(list).toContain('## Sin fecha');
  expect(list).toContain('Llamar a mamá');
  expect((await json('task', 'list')).some((t: { project_key: string }) => t.project_key === 'CASA')).toBe(false);
  expect((await json('task', 'list', '--space', 'Vida')).length).toBeGreaterThan(0);
  expect((await json('project', 'list')).some((p: { project: { key: string } }) => p.project.key === 'CASA')).toBe(false);
  expect((await json('project', 'list', '--space', 'vida')).map((p: { project: { key: string } }) => p.project.key)).toEqual(['CASA']);
  const { key } = await json('task', 'add', 'Renovar el dominio', '--project', 'CASA');
  const edited = await tb('task', 'edit', key, '--due', 'el viernes');
  expect(edited).toMatch(/Leí «el viernes»: vence el (viernes|\d+ de \p{L}+)\./u);
  expect(await run(['task', 'edit', key, '--due', 'cuando pueda'])).toMatchObject({ err: expect.stringContaining('No entendí la fecha') });
  const since = new Date(Date.now() - 3 * 86_400_000).toISOString();
  const until = new Date(Date.now() + 3 * 86_400_000).toISOString();
  expect(await tb(...owner, 'life', 'remind', '--since', since, '--until', until)).toMatch(/(Mañana|Hoy) vence: Pagar la luz/);
  expect(await tb('life', 'hide', 'on')).toContain('oculta en este equipo');
  expect(JSON.parse(readFileSync(join(board.folder, 'cli', 'state', 'life.json'), 'utf8'))).toMatchObject({ hide: true });
  expect(await json('life', 'remind', '--since', since, '--until', until)).toEqual([]);
  expect(await tb('life', 'hide')).toContain('oculta');
  expect(await tb('life', 'hide', 'off')).toContain('se ve en este equipo');
});
