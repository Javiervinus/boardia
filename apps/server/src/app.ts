import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, statfs } from 'node:fs/promises';
import { hostname } from 'node:os';
import { Readable } from 'node:stream';
import { APP_VERSION, BoardError, dayOf, frameText, homeAddress, newId, ORIGINS, parseDue, schemas, type CopyInfo, type Input, type StorageState } from '@task-board/core';
import * as db from '@task-board/db';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import { checkSingle, type Backups, type Single } from './backup.ts';
import { freeAt } from './disks.ts';
import { receive } from './blobs.ts';
import { saveConfig, type DataFolder, type SecretsFile, type ServerConfig } from './config.ts';
import { checkLink, deliver, signedPath } from './files.ts';
import { homeRoutes, type Home } from './home.ts';
import type { Jira } from './jira.ts';
import { liveEvents } from './live.ts';
import type { Meaning } from './meaning.ts';
import { webApp } from './web.ts';

type Env = { Variables: { caller: db.Caller } };
type C = Context<Env>;

export interface AppParts {
  store: db.Store;
  folder: DataFolder;
  secrets: SecretsFile;
  config: ServerConfig;
  backups: Backups;
  jira: Jira;
  home: Home;
  meaning: Meaning;
  /** Puts the board of a copy in the place of this empty one. */
  replace: (copy: Readable, passphrase: string | undefined, caller: db.Caller) => Promise<CopyInfo>;
  stopped: AbortSignal;
}

const COPY_START = 5 * 1024 * 1024;
const COPY_LINK_MS = 10 * 60_000;
const APP_ORIGINS = ['tauri://localhost', 'http://tauri.localhost', 'https://tauri.localhost'];

export function createApp({ store, folder, secrets, config, backups, jira, home, meaning, replace, stopped }: AppParts): Hono<Env> {
  const app = new Hono<Env>();

  const allowed = (origin: string, host: string | undefined) => APP_ORIGINS.includes(origin) || config.origins.includes(origin) || (URL.canParse(origin) && new URL(origin).host === host);

  app.onError((error, c) => {
    const known = error instanceof BoardError ? error : new BoardError('internal');
    if (known.code === 'internal') console.error(error);
    // The rest of a file that is too big is never read, so that connection cannot be used again.
    if (known.status === 413) c.header('connection', 'close');
    if (known.code === 'home_moving') c.header('retry-after', '5');
    if (known.code === 'jira_wait') c.header('retry-after', String((known.details as { seconds: number }).seconds));
    return c.json({ error: { code: known.code, message: known.message, details: known.details } }, known.status as 400);
  });
  // A closed home lets its pages ask the new one to prove it holds the board, and nothing else.
  const web = webApp(config.web, () => {
    const { state, moved_to } = home.block();
    return state === 'closed' && moved_to?.url ? homeAddress(moved_to.url) : null;
  });
  app.notFound(async (c) => {
    const page = c.req.method === 'GET' && !/^\/(api|files|jira-files|copy)\//.test(c.req.path) ? await web(c.req.path, /\bgzip\b/.test(c.req.header('accept-encoding') ?? '')) : null;
    if (page) return page;
    const error = new BoardError('not_found', { what: c.req.path });
    return c.json({ error: { code: error.code, message: error.message } }, 404);
  });

  // A page from another site, or a frame without origin, gets nothing even if it has an address to try.
  app.use(async (c, next) => {
    const origin = c.req.header('origin');
    // The proof answers any page: it carries no key, and it is how a page of the old address checks the new one.
    if (origin && !allowed(origin, c.req.header('host')) && c.req.path !== '/api/v1/home/proof') throw new BoardError('origin_rejected');
    await next();
  });
  app.use('/api/*', cors({ origin: (origin) => origin, allowHeaders: ['authorization', 'content-type', 'idempotency-key', 'last-event-id', 'x-passphrase'], allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], maxAge: 600 }));

  // The apps read the version of the server to say when one of them is behind.
  app.use('/healthz', cors({ origin: (origin) => origin, allowMethods: ['GET'], maxAge: 600 }));
  app.get('/healthz', (c) => c.json({ ok: true, version: APP_VERSION, instance_id: store.instanceId, term: home.value.term, state: home.value.state }));

  app.get('/files/:id', async (c) => {
    const link = checkLink(secrets.values.link_key, c.req.param('id'), c.req.query());
    const file = store.read(store.system, (x) => db.attachmentDto(x, db.getAttachment(x, link.id)));
    return deliver(folder, file, c.req.header('range'), link, c.req.query('d') === '1');
  });

  // A file of Jira passes through without being kept. The address is the key, for five minutes.
  app.get('/jira-files/:token', async (c) => {
    if (!home.isOpen) throw home.error();
    return jira.file(c.req.param('token'), c.req.header('range'), c.req.raw.signal);
  });

  const sendSingle = ({ source, name }: Single) =>
    new Response(Readable.toWeb(source) as ReadableStream, { headers: { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename="${name}"`, 'cache-control': 'no-store' } });
  /** The files that were asked for. `key` opens the address of one, and `id` follows it. */
  const singles = new Map<string, Single & { key: string }>();
  app.get('/copy/:key', (c) => {
    const single = [...singles.values()].find(({ key, state }) => key === c.req.param('key') && state.state === 'waiting');
    if (!single) throw new BoardError('not_found', { what: 'copy' });
    return sendSingle(single);
  });

  const api = app.basePath('/api/v1');
  const jsonLimit = bodyLimit({ maxSize: 2 * 1024 * 1024, onError: () => { throw new BoardError('too_large', { kind: 'JSON', max: 2 }); } });

  homeRoutes(api, { home: () => home, store: () => store, folder, linkKey: () => secrets.values.link_key });

  api.post('/pair', jsonLimit, async (c) => {
    // A board that moved pairs no new device: they go to the new home.
    if (home.value.state === 'closed') throw home.error();
    const input = await body(c, 'pair');
    const paired = store.write(store.system, null, (x) => db.pair(x, input));
    if (!paired) throw new BoardError('pairing_failed');
    return c.json({ ...paired, instance_id: store.instanceId });
  });

  api.use('*', async (c, next) => {
    const secret = /^Bearer (\S+)$/.exec(c.req.header('authorization') ?? '')?.[1];
    const caller = secret ? store.authenticate(secret) : null;
    if (!caller) throw new BoardError('unauthorized');
    c.set('caller', caller);
    await next();
  });
  api.use('*', (c, next) => (/^\/api\/v1\/(attachments|restore|restore\/check)$/.test(c.req.path) ? next() : jsonLimit(c, next)));

  const read = <T>(c: C, operation: (x: db.Ctx) => T) => c.json(store.read(c.var.caller, operation) as object);
  const id = (c: C, name = 'id') => c.req.param(name)!;

  function mutation(c: C, content: string | Buffer, keepResponse = true): db.Mutation {
    const key = c.req.header('idempotency-key');
    if (!key || key.length > 100) throw new BoardError('idempotency_missing');
    const url = new URL(c.req.url);
    const at = c.req.header('x-at');
    if (at && Number.isNaN(Date.parse(at))) throw new BoardError('invalid', { path: 'x-at', message: at });
    return { key, requestHash: createHash('sha256').update(`${c.req.method} ${url.pathname}${url.search}\n`).update(content).digest('hex'), keepResponse, at: at && new Date(at).toISOString() };
  }

  /** Validates the body, runs one operation in one transaction and answers with its result, and what `after` adds to it once saved. */
  function write<K extends keyof typeof schemas, R>(schema: K, operation: (x: db.Ctx, input: Input<K>, c: C) => R, keepResponse = true, after?: (c: C, result: R) => Promise<object>) {
    return async (c: C) => {
      const text = await c.req.text();
      const input = parse(schema, text);
      const result = store.write(c.var.caller, mutation(c, text, keepResponse), (x) => operation(x, input, c));
      if (isConflict(result)) throw new BoardError('version_conflict', {}, result.conflict);
      return c.json(after ? await after(c, result) : (result as object));
    };
  }
  const act = (operation: (x: db.Ctx, c: C) => unknown) => async (c: C) => c.json(store.write(c.var.caller, mutation(c, ''), (x) => operation(x, c)) as object);
  const owner = (c: C) => {
    if (!c.var.caller.owner) throw new BoardError('owner_only');
  };
  const flag = (c: C, name: string) => ['1', 'true'].includes(c.req.query(name) ?? '');
  const number = (c: C, name: string) => {
    const value = c.req.query(name);
    if (value === undefined) return undefined;
    if (!/^\d{1,15}$/.test(value)) throw new BoardError('invalid', { path: name, message: value });
    return Number(value);
  };

  api.get('/me', (c) => {
    const { actorId, kind, name, owner } = c.var.caller;
    return read(c, (x) => ({ actor: { id: actorId, kind, name }, kind, owner, instance_id: store.instanceId, seq: db.lastSeq(x), limits: config.limits, token_id: c.var.caller.tokenId, home: home.block() }));
  });

  api.get('/home', (c) => {
    owner(c);
    return c.json(home.info());
  });
  api.post('/home/take-over', async (c) => {
    owner(c);
    return c.json(await home.takeOver(await body(c, 'takeOver')));
  });
  api.post('/home/search', async (c) => {
    owner(c);
    return c.json(home.search((await body(c, 'homeSearch')).on));
  });
  api.post('/home/choose', async (c) => {
    owner(c);
    const input = await body(c, 'homeChoose');
    // The file opens with the passphrase of the copies, so it has to be that one.
    await backups.checkPassphrase(input.passphrase);
    return c.json(await home.choose(input));
  });
  api.post('/home/close', async (c) => {
    owner(c);
    return c.json(home.close((await body(c, 'homeClose')).url));
  });
  api.post('/home/address', async (c) => {
    owner(c);
    return c.json(await home.address(await body(c, 'homeAddress')));
  });
  api.get('/home/changes', async (c) => {
    owner(c);
    const after = c.req.query('after');
    if (after !== undefined && !/^\d{1,15}$/.test(after)) throw new BoardError('invalid', { path: 'after', message: after });
    return c.json(await home.compare(after === undefined ? undefined : Number(after)));
  });
  api.post('/home/seen', async (c) => {
    await home.seen((await body(c, 'homeSeen')).url);
    return c.json({ ok: true });
  });
  api.put('/limits', write('setLimits', (x, input) => {
    x.requireOwner();
    const limits = { ...config.limits, ...input, ...(input.video && { file: input.video }) };
    saveConfig(folder, { limits });
    Object.assign(config, { limits });
    x.emit({ entity: 'instance', id: store.instanceId, op: 'limits_changed' });
    return limits;
  }));
  api.get('/instance/fingerprint', (c) => {
    owner(c);
    return c.json(store.fingerprint());
  });
  api.post('/pairing-codes', async (c) => {
    const code = store.write(c.var.caller, mutation(c, '', false), db.createPairingCode);
    return c.json({ ...code, instance_id: store.instanceId });
  });
  api.get('/tokens', (c) => read(c, db.listTokens));
  api.post('/tokens', write('createToken', db.createToken, false));
  api.delete('/tokens/:id', act((x, c) => db.revokeToken(x, id(c))));
  api.post('/tokens/:id/restore', act((x, c) => db.restoreToken(x, id(c))));

  api.get('/spaces', (c) => read(c, (x) => db.listSpaces(x, flag(c, 'archived'))));
  api.post('/spaces', write('createSpace', db.createSpace));
  api.patch('/spaces/:id', write('patchSpace', (x, input, c) => db.patchSpace(x, id(c), input)));
  api.post('/spaces/:id/archive', act((x, c) => db.archiveSpace(x, id(c))));
  api.post('/spaces/:id/restore', act((x, c) => db.restoreSpace(x, id(c))));
  api.get('/statuses', (c) => read(c, (x) => x.statuses));
  api.get('/labels', (c) => read(c, db.listLabels));
  api.post('/labels', write('createLabel', db.createLabel));
  api.patch('/labels/:id', write('patchLabel', (x, input, c) => db.patchLabel(x, id(c), input)));

  api.get('/overview', (c) => read(c, (x) => ({ projects: db.overview(x), collectors: db.collectors(x), seq: db.lastSeq(x) })));
  api.get('/shelf', (c) => read(c, db.listShelf));
  api.get('/projects', (c) => read(c, (x) => db.listProjects(x, flag(c, 'archived'))));
  api.post('/projects', write('createProject', db.createProject));
  api.get('/projects/:id', (c) => read(c, (x) => db.projectDetail(x, id(c))));
  api.get('/project-keys', (c) => read(c, db.takenKeys));
  /** The project of a connected tool stays as it is: the next reading needs it. */
  const unlinked = (x: db.Ctx, ref: string) => {
    const { id, name } = db.getProject(x, ref);
    if (jira.state()?.project_id === id) throw new BoardError('external_linked', { name, tool: ORIGINS.jira });
  };
  api.patch('/projects/:id', write('patchProject', (x, input, c) => {
    if (input.origin && input.origin !== 'jira') unlinked(x, id(c));
    return db.patchProject(x, id(c), input);
  }));
  api.post('/projects/:id/archive', act((x, c) => {
    unlinked(x, id(c));
    return db.archiveProject(x, id(c));
  }));
  api.post('/projects/:id/restore', act((x, c) => db.restoreProject(x, id(c))));
  api.post('/projects/:id/note', write('setNote', (x, input, c) => db.setProjectNote(x, id(c), input.text)));
  api.put('/projects/:id/icon', write('icon', (x, input, c) => db.setIcon(x, id(c), input)));
  api.put('/projects/:id/icon-auto', write('autoIcon', (x, input, c) => db.setAutoIcon(x, id(c), input.attachment_ids)));
  api.get('/projects/:id/launch', (c) => read(c, (x) => db.launchView(x, id(c))));
  api.post('/projects/:id/pages', write('createPage', (x, input, c) => db.createPage(x, id(c), input)));
  api.post('/projects/:id/repos', write('linkRepo', (x, input, c) => db.linkRepo(x, id(c), input)));
  api.get('/repos', (c) => read(c, (x) => db.listRepos(x, { machine: c.req.query('machine') })));
  api.delete('/repos/:id', act((x, c) => db.unlinkRepo(x, id(c))));

  api.patch('/pages/:id', write('patchPage', (x, input, c) => db.patchPage(x, id(c), input)));
  api.post('/pages/:id/archive', act((x, c) => db.archivePage(x, id(c), true)));
  api.post('/pages/:id/restore', act((x, c) => db.archivePage(x, id(c), false)));
  api.get('/documents/:id', (c) => read(c, (x) => db.documentDto(x, db.getDocument(x, id(c)))));
  api.put('/documents/:id', write('saveDocument', (x, input, c) => db.saveDocument(x, id(c), input)));
  api.post('/documents/:id/ops', write('documentOp', (x, { note, ...op }, c) => {
    const saved = db.editDocument(x, id(c), op);
    if (note !== undefined) db.noteDocumentOwner(x, id(c), note);
    return saved;
  }));
  api.get('/documents/:id/versions', (c) => read(c, (x) => db.listVersions(x, id(c), c.req.query('bodies') === '1')));
  api.get('/documents/:id/versions/:version', (c) => read(c, (x) => db.getVersion(x, id(c), id(c, 'version'))));
  api.post('/documents/:id/restore', write('restoreVersion', (x, input, c) => db.restoreVersion(x, id(c), input.version_id)));

  api.get('/tasks', (c) =>
    read(c, (x) =>
      db.listTasks(x, {
        project: c.req.query('project'),
        space: c.req.query('space'),
        status: c.req.query('status'),
        include_subtasks: flag(c, 'include_subtasks'),
        archived: flag(c, 'archived'),
        launch: flag(c, 'launch'),
        blocked: flag(c, 'blocked'),
        work: flag(c, 'work'),
      }),
    ));
  // A date in words, read on the day of the server, so that a command can show it before saving.
  api.get('/due', (c) => {
    const text = c.req.query('text') ?? '';
    if (text.length > 200) throw new BoardError('too_long', { field: 'text', length: text.length, max: 200 });
    return read(c, (x) => {
      const today = dayOf(new Date(x.now));
      return { ...parseDue(text, today), today };
    });
  });
  api.get('/life', (c) => read(c, (x) => db.lifeList(x, c.req.query('space'))));
  api.get('/life/reminders', (c) => {
    const moment = (name: string) => {
      const value = c.req.query(name);
      if (!value || Number.isNaN(Date.parse(value))) throw new BoardError('invalid', { path: name, message: value ?? '' });
      return new Date(value);
    };
    const since = moment('since');
    const until = moment('until');
    return read(c, (x) => db.lifeReminders(x, { since, until }));
  });
  // With the search by meaning, a new task comes back with the ones that look the same, so an agent does not add a copy.
  api.post('/tasks', write('createTask', db.createTask, true, async (c, task) => (meaning.on ? { ...task, similar: await meaning.similar(c.var.caller, task.id) } : task)));
  api.post('/tasks/transfer', write('moveTasks', db.moveTasks));
  api.get('/tasks/:id', (c) => read(c, (x) => db.taskDetail(x, id(c), c.req.query('machine'))));
  api.patch('/tasks/:id', write('patchTask', (x, input, c) => db.patchTask(x, id(c), input)));
  api.post('/tasks/:id/start', write('startTask', (x, input, c) => db.startTask(x, id(c), input)));
  api.post('/tasks/:id/move', write('moveTask', (x, input, c) => db.moveTask(x, id(c), input)));
  api.post('/tasks/:id/done', write('closeTask', (x, input, c) => db.closeTask(x, id(c), 'done', input)));
  api.post('/tasks/:id/cancel', write('closeTask', (x, input, c) => db.closeTask(x, id(c), 'canceled', input)));
  api.post('/tasks/:id/block', write('blockTask', (x, input, c) => db.blockTask(x, id(c), input)));
  api.post('/tasks/:id/unblock', write('noteOnly', (x, input, c) => db.unblockTask(x, id(c), input)));
  api.post('/tasks/:id/note', write('setNote', (x, input, c) => db.setTaskNote(x, id(c), input.text)));
  api.post('/tasks/:id/convert', write('convertTask', (x, input, c) => db.convertTask(x, id(c), input)));
  api.post('/tasks/:id/project', write('moveToProject', (x, input, c) => db.moveToProject(x, id(c), input)));
  api.post('/tasks/:id/order', write('orderSubtask', (x, input, c) => db.orderSubtask(x, id(c), input)));
  api.post('/tasks/:id/archive', write('noteOnly', (x, input, c) => db.archiveTask(x, id(c), input)));
  api.post('/tasks/:id/restore', act((x, c) => db.restoreTask(x, id(c))));

  api.get('/comments', (c) => {
    const type = c.req.query('target_type');
    if (type !== 'task' && type !== 'project' && type !== 'page') throw new BoardError('invalid', { path: 'target_type', message: 'task | project | page' });
    return read(c, (x) => db.listComments(x, type, c.req.query('target') ?? ''));
  });
  api.post('/comments', write('createComment', (x, { note, ...input }) => {
    const comment = db.addComment(x, input);
    if (note !== undefined && input.target_type === 'task') db.setTaskNote(x, input.target, note);
    if (note !== undefined && input.target_type === 'project') db.setProjectNote(x, input.target, note);
    return comment;
  }));
  api.patch('/comments/:id', write('patchComment', (x, input, c) => db.editComment(x, id(c), input.body)));
  api.post('/comments/:id/archive', act((x, c) => db.archiveComment(x, id(c))));

  api.post('/attachments', async (c) => {
    const { space = '', name = '', alt = '', use } = c.req.query();
    if (!c.req.raw.body) throw new BoardError('empty_file');
    // Everything that can fail without the file is checked before receiving it.
    store.read(c.var.caller, (x) => db.openSpace(x, space));
    if (!alt.trim() && !c.var.caller.owner) throw new BoardError('alt_required');
    mutation(c, '');
    const file = await receive(folder, c.req.raw.body, { name, logo: use === 'logo', limits: config.limits });
    return c.json(store.write(c.var.caller, mutation(c, file.sha256), (x) => db.createAttachment(x, { ...file, space, name, alt })));
  });
  api.post('/attachments/links', async (c) => {
    const { items } = await body(c, 'signLinks');
    if (items.some((item) => item.mode === 'run')) owner(c);
    return read(c, (x) =>
      items.map((item) => {
        const attachment = db.attachmentDto(x, db.getAttachment(x, item.id));
        return { ...signedPath(secrets.values.link_key, attachment, item.mode ?? 'rest', item.theme ?? 'light'), attachment };
      }),
    );
  });
  const attachment = (c: C) => store.read(c.var.caller, (x) => db.attachmentDto(x, db.getAttachment(x, id(c))));
  api.get('/attachments/:id', (c) => c.json(attachment(c)));
  api.patch('/attachments/:id', write('patchAttachment', (x, input, c) => db.patchAttachment(x, id(c), input)));
  api.get('/attachments/:id/content', (c) => deliver(folder, attachment(c), c.req.header('range'), null));
  api.get('/attachments/:id/text', async (c) => {
    const file = attachment(c);
    if (file.kind !== 'html') throw new BoardError('no_text');
    return c.json({ attachment: file, text: frameText(await readFile(folder.blob(file.sha256), 'utf8')) });
  });
  api.get('/storage', async (c) => {
    const used = store.read(c.var.caller, db.storage);
    const disk = await statfs(folder.root);
    return c.json({ ...used, warning: used.bytes > config.limits.storageWarning, free: disk.bavail * disk.bsize, machine: hostname() } satisfies StorageState);
  });

  api.get('/events', (c) => liveEvents(c, store, home, c.var.caller, number(c, 'since') ?? (Number(c.req.header('last-event-id')) || 0), stopped));
  api.get('/history', (c) => read(c, (x) => db.history(x, { task: c.req.query('task'), subtasks: c.req.query('subtasks') === '1', project: c.req.query('project'), before: number(c, 'before'), since: number(c, 'since'), limit: number(c, 'limit') })));
  api.get('/search', async (c) => {
    const q = c.req.query('q') ?? '';
    const text = meaning.on ? store.read(c.var.caller, (x) => db.meaningText(x, q)) : '';
    const vector = text ? await meaning.query(text) : null;
    return read(c, (x) => db.search(x, q, { jira: jira.state(), meaning: vector }));
  });
  // An open task that means about the same as a title still being written: what is already there, before it is made twice.
  api.get('/search/similar', async (c) => c.json(await meaning.like(c.var.caller, (c.req.query('q') ?? '').slice(0, 300))));
  // How many texts there are counts what an agent does not read too: only the owner sees the numbers.
  api.get('/search/meaning', (c) => {
    const { done, total, ...state } = meaning.status();
    return c.json(c.var.caller.owner ? { ...state, done, total } : state);
  });
  // What he searched may name things of folders an agent does not read: only the owner lists it.
  api.get('/search/misses', (c) => {
    owner(c);
    return read(c, db.searchMisses);
  });
  api.post('/search/misses', write('searchMiss', db.addSearchMiss, false));
  api.get('/read-marks', (c) => read(c, db.readMarks));
  api.put('/read-marks', write('readMark', db.setReadMark));
  api.post('/activity/commits', write('commits', db.addCommits));
  api.post('/activity/heartbeat', write('heartbeat', db.heartbeat));

  api.use('/backups/*', async (c, next) => {
    owner(c);
    await next();
  });
  api.get('/backups', (c) => c.json(backups.state()));
  api.post('/backups', async (c) => c.json(await backups.daily()));
  api.put('/backups/passphrase', async (c) => {
    const { passphrase, current } = await body(c, 'setPassphrase');
    await backups.setPassphrase(passphrase, current);
    return c.json({ ok: true });
  });
  api.post('/backups/verify', async (c) => c.json(await backups.verify((await body(c, 'withPassphrase')).passphrase)));
  api.post('/backups/single', async (c) => {
    return sendSingle(await backups.single((await body(c, 'withPassphrase')).passphrase));
  });
  // A browser saves a file from an address, and an address cannot carry the key of the device.
  api.post('/backups/single/link', async (c) => {
    const single = await backups.single((await body(c, 'withPassphrase')).passphrase);
    const [id, key] = [newId(), randomBytes(24).toString('base64url')];
    for (const [old, { state }] of singles) if (state.state === 'done' || state.state === 'failed') singles.delete(old);
    singles.set(id, { ...single, key });
    setTimeout(() => void (single.state.state === 'waiting' && single.stop()), COPY_LINK_MS).unref();
    return c.json({ id, path: `/copy/${key}`, name: single.name, size: single.size });
  });
  const single = (c: C) => {
    const found = singles.get(id(c));
    if (!found) throw new BoardError('not_found', { what: 'copy' });
    return found;
  };
  api.get('/backups/single/:id', (c) => c.json(single(c).state));
  api.delete('/backups/single/:id', async (c) => {
    await single(c).stop();
    return c.json({ ok: true });
  });
  api.patch('/backups', async (c) => c.json(backups.set(await body(c, 'patchBackups'))));
  api.get('/backups/disks', async (c) => c.json(await backups.disks()));
  api.post('/backups/passphrase/check', async (c) => {
    await backups.checkPassphrase((await body(c, 'checkPassphrase')).passphrase);
    return c.json({ ok: true });
  });
  api.put('/backups/place', async (c) => {
    await backups.setPlace((await body(c, 'setBackupPlace')).address);
    void backups.runIfDue();
    return c.json(backups.state());
  });

  // The key travels here and is never stored with the requests, so these do not use `write`.
  api.use('/connections/*', async (c, next) => {
    owner(c);
    // The key of Jira does not travel: after a move it is connected again in the new home.
    // What is read from Jira when a task is opened belongs to the open home only.
    if ((c.req.method !== 'GET' || c.req.path.startsWith('/api/v1/connections/jira/issues/') || c.req.path === '/api/v1/connections/jira/search') && !home.isOpen) throw home.error();
    await next();
  });
  api.get('/connections/jira', (c) => c.json(jira.state()));
  /** What is opened or moved in Jira is for the app of the owner: the key of `tb`, which agents may use, cannot. */
  const app_ = (c: C) => {
    if (c.var.caller.cli) throw new BoardError('jira_app_only');
    return store.read(store.system, (x) => db.tokenRow(x, c.var.caller.tokenId)?.name ?? '');
  };
  api.get('/connections/jira/issues/:key', async (c) => c.json(await jira.issue(id(c, 'key'), app_(c))));
  /** What Jira has with some words, for the search of the app. */
  api.get('/connections/jira/search', async (c) => {
    app_(c);
    return c.json(await jira.find((c.req.query('q') ?? '').slice(0, 200)));
  });
  api.get('/connections/jira/issues/:key/comments', async (c) => {
    const device = app_(c);
    const start = Number(c.req.query('start') ?? 0);
    if (!Number.isSafeInteger(start) || start < 0 || start > 1_000_000) throw new BoardError('invalid', { path: 'start', message: '0…1000000' });
    return c.json(await jira.comments(id(c, 'key'), start, device));
  });
  api.post('/connections/jira/files/links', async (c) => {
    const device = app_(c);
    return c.json(await jira.fileLinks(await body(c, 'jiraFileLinks'), config.limits, device));
  });
  api.put('/connections/jira/writes', async (c) => {
    const { on } = await body(c, 'setJiraWrites');
    // Anyone of the owner may turn it off; only the app turns it on.
    if (on) app_(c);
    return c.json(jira.setWrites(on));
  });
  api.put('/connections/jira/order', async (c) => c.json(await jira.setOrder((await body(c, 'setJiraOrder')).order)));
  api.post('/connections/jira/issues/:key/move', async (c) => {
    const device = app_(c);
    return c.json(await jira.move(id(c, 'key'), await body(c, 'moveJira'), device));
  });
  api.post('/connections/jira', async (c) => c.json(await jira.connect(await body(c, 'connectJira'))));
  api.put('/connections/jira/token', async (c) => c.json(await jira.setToken(await body(c, 'setJiraToken'))));
  api.post('/connections/jira/read', async (c) => c.json(await jira.read()));
  api.post('/connections/jira/restore', async (c) => c.json(await jira.restore()));
  api.delete('/connections/jira', (c) => {
    jira.remove();
    return c.json({ ok: true });
  });

  api.use('/restore/*', async (c, next) => {
    owner(c);
    await next();
  });
  const passphraseOf = (c: C) => {
    const passphrase = c.req.header('x-passphrase');
    try {
      return passphrase && decodeURIComponent(passphrase);
    } catch {
      throw new BoardError('backup_wrong_passphrase');
    }
  };
  api.post('/restore/check', bodyLimit({ maxSize: COPY_START }), async (c) => {
    const copy = await checkSingle(Readable.from([Buffer.from(await c.req.arrayBuffer())]), passphraseOf(c));
    // Asked again while the disk fills or empties: the device compares it with the size of the file.
    return c.json({ ...copy, free: await freeAt(folder.root) });
  });
  api.post('/restore', async (c) => {
    if (!c.req.raw.body) throw new BoardError('empty_file');
    return c.json(await replace(Readable.fromWeb(c.req.raw.body as never), passphraseOf(c), c.var.caller));
  });

  return app;
}

const isConflict = (value: unknown): value is { conflict: db.DocumentConflict } => typeof value === 'object' && value !== null && 'conflict' in value;

const body = async <K extends keyof typeof schemas>(c: Context, schema: K): Promise<Input<K>> => parse(schema, await c.req.text());

function parse<K extends keyof typeof schemas>(schema: K, text: string): Input<K> {
  let value: unknown;
  try {
    value = text ? JSON.parse(text) : {};
  } catch {
    throw new BoardError('invalid', { path: 'body', message: 'JSON' });
  }
  const result = schemas[schema].safeParse(value);
  if (result.success) return result.data as Input<K>;
  const issue = result.error.issues[0]!;
  throw new BoardError('invalid', { path: issue.path.join('.') || 'body', message: issue.message }, { issues: result.error.issues });
}
