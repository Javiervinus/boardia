import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fails, testBoard, type TestBoard } from './helpers.ts';

let board: TestBoard;
beforeAll(async () => {
  board = await testBoard();
  await board.owner.createProject({ key: 'FARO', name: 'El Faro', space: 'personal' });
  await board.owner.createProject({ key: 'OTR', name: 'Otro', space: 'freelance' });
  await board.owner.createProject({ key: 'EMP', name: 'Secreto', space: 'company' });
});
afterAll(() => board.close());

const add = (title: string, more: object = {}) => board.agent.createTask({ project: 'FARO', title, ...more });

describe('tasks', () => {
  it('gives keys in order and starts in the first column', async () => {
    const [one, two] = [await add('Una'), await add('Dos')];
    expect([one.key, two.key]).toEqual(['FARO-1', 'FARO-2']);
    expect(one).toMatchObject({ category: 'todo', status: 'Por hacer', created_by: { name: 'Robot', kind: 'agent' } });
  });

  it('puts a task on top only when asked, and tells what came after a number', async () => {
    const { seq } = (await board.owner.history({ limit: 1 }))[0]!;
    const low = await add('Abajo');
    const top = await add('Arriba', { first: true });
    const said = await board.agent.addComment({ target_type: 'task', target: low.key, body: 'Listo.' });
    expect(top.position < (await board.owner.task('FARO-1')).task.position && low.position > top.position).toBe(true);
    const later = await board.owner.history({ since: seq });
    expect(later.every((x) => x.seq > seq)).toBe(true);
    expect(later.find((x) => x.entity_id === said.id)).toMatchObject({ task_id: low.id });
    expect((await board.owner.labels()).map((x) => x.name)).toContain('idea');
  });

  it('keeps the note with its author and clears nothing on its own', async () => {
    const task = await add('Con nota');
    await board.agent.startTask(task.key, { note: 'Hecho: base. Sigue: pantalla.' });
    const detail = await board.owner.task(task.key);
    expect(detail.left).toMatchObject({ state: 'current', note: { text: 'Hecho: base. Sigue: pantalla.', author: { name: 'Robot' } } });
    expect(detail.task).toMatchObject({ category: 'doing' });
    await fails(board.agent.noteTask(task.key, 'x'.repeat(281)), 'too_long');
  });

  it('lifts a block when its cause is done, and not when it is canceled', async () => {
    const [cause, a, b] = [await add('Causa'), await add('Espera A'), await add('Espera B')];
    await fails(board.agent.blockTask(a.key, {}), 'block_empty');
    expect((await board.agent.blockTask(a.key, { by: cause.key, reason: 'Falta el contrato' })).block).toMatchObject({ reason: 'Falta el contrato', by: { key: cause.key, state: 'open' } });
    await fails(board.agent.blockTask(cause.key, { by: a.key }), 'block_cycle');
    await board.agent.doneTask(cause.key);
    expect((await board.agent.task(a.key)).task).toMatchObject({ block: null, unblocked: { by_key: cause.key } });

    const other = await add('Otra causa');
    await board.agent.blockTask(b.key, { by: other.key });
    await board.agent.cancelTask(other.key);
    expect((await board.agent.task(b.key)).task.block?.by).toMatchObject({ key: other.key, state: 'canceled' });
    expect((await board.agent.unblockTask(b.key)).block).toBeNull();
  });

  it('asks what to do with open subtasks before closing the main one', async () => {
    const main = await add('Principal');
    const sub = await board.agent.createTask({ parent: main.key, title: 'Paso uno' });
    expect(sub.parent?.key).toBe(main.key);
    await fails(board.agent.createTask({ parent: sub.key, title: 'Nieta' }), 'subtask_depth');
    await fails(board.agent.doneTask(main.key), 'open_subtasks');
    expect((await board.agent.task(main.key)).task.category).toBe('todo');
    await board.agent.doneTask(main.key, { open_subtasks: 'done' });
    expect((await board.agent.task(sub.key)).task.category).toBe('done');
    expect((await board.agent.task(main.key)).task.subtasks).toEqual({ total: 1, done: 1, canceled: 0 });
  });

  it('only lets the owner take a task out of the launch list', async () => {
    const task = await add('Publicar', { for_launch: true });
    await fails(board.agent.patchTask(task.key, { for_launch: false }), 'launch_owner_only');
    await fails(board.agent.archiveTask(task.key), 'launch_owner_only');
    await fails(board.agent.moveToProject(task.key, { project: 'OTR' }), 'launch_owner_only');
    expect((await board.agent.launch('FARO')).items.map((x) => x.key)).toContain(task.key);
    expect((await board.owner.patchTask(task.key, { for_launch: false })).for_launch).toBe(false);
  });

  it('keeps old keys working after moving to another project', async () => {
    const task = await add('Viajera');
    const moved = await board.owner.moveToProject(task.key, { project: 'OTR' });
    expect(moved.key).toMatch(/^OTR-/);
    expect((await board.agent.task(task.key)).task.key).toBe(moved.key);
  });

  it('orders cards between two neighbors', async () => {
    const project = 'OTR';
    const [a, b, c] = [await board.agent.createTask({ project, title: 'a' }), await board.agent.createTask({ project, title: 'b' }), await board.agent.createTask({ project, title: 'c' })];
    await board.agent.moveTask(c.key, { status: 'todo', after: a.key, before: b.key });
    const order = (await board.agent.tasks({ project })).map((x) => x.title).filter((x) => x.length === 1);
    expect(order).toEqual(['a', 'c', 'b']);
  });

  it('notes a search of the app that found nothing, with only the text, the time and where', async () => {
    expect(await board.owner.addSearchMiss({ text: 'pasajes', from: 'app' })).toEqual({ ok: true });
    await fails(board.owner.addSearchMiss({ text: 'x', from: 'otro' } as never), 'invalid');
    await fails(board.owner.addSearchMiss({ text: 'x'.repeat(201), from: 'app' }), 'invalid');
    expect(await board.owner.searchMisses()).toEqual(expect.arrayContaining([{ text: 'pasajes', from: 'app', at: expect.any(String) }]));
    await fails(board.agent.searchMisses(), 'owner_only');
  });

  it('moves by category or id, never by the name of a column', async () => {
    const task = await board.agent.createTask({ project: 'OTR', title: 'Por categoría' });
    for (const status of ['En marcha', 'Hecho', 'Por hacer']) {
      const error = await fails(board.agent.moveTask(task.key, { status }), 'status_unknown');
      expect(error.message).toContain('todo, doing, done, canceled');
    }
    await fails(board.agent.createTask({ project: 'OTR', title: 'x', status: 'En marcha' }), 'status_unknown');
    const doing = await board.agent.moveTask(task.key, { status: 'doing' });
    expect(doing.category).toBe('doing');
    expect((await board.agent.moveTask(task.key, { status: 'todo' })).category).toBe('todo');
    expect((await board.agent.moveTask(task.key, { status: doing.status_id })).category).toBe('doing');
  });
});

describe('a project filled by another tool', () => {
  it('takes no task from here, whoever asks and whatever the way', async () => {
    await fails(board.agent.createProject({ key: 'NUBE', name: 'Nube', space: 'freelance', origin: 'jira' }), 'owner_only');
    await board.owner.createProject({ key: 'NUBE', name: 'Nube', space: 'freelance' });
    const old = await board.owner.createTask({ project: 'NUBE', title: 'De antes' });
    await fails(board.owner.patchProject('NUBE', { origin: 'jira' }), 'project_has_tasks');
    await board.owner.archiveTask(old.key);
    expect(await board.owner.patchProject('NUBE', { origin: 'jira' })).toMatchObject({ origin: 'jira', connection_id: null });

    const own = await add('De aquí');
    for (const api of [board.owner, board.agent]) {
      expect((await fails(api.createTask({ project: 'NUBE', title: 'No entra' }), 'external_project')).message).toContain('Las tareas de Nube se crean en Jira');
      await fails(api.createTask({ parent: old.key, title: 'Tampoco' }), 'archived');
      await fails(api.moveToProject(own.key, { project: 'NUBE' }), 'external_project');
    }
    await fails(board.owner.restoreTask(old.key), 'external_project');
    expect((await board.owner.task(own.key)).task.key).toBe(own.key);
    expect((await board.agent.noteProject('NUBE', 'Hecho: nada. Sigue: conectar.')).note?.text).toContain('conectar');
    await board.agent.createPage('NUBE', { title: 'Guía' });
  });
});

describe('codes', () => {
  it('changes the code of a project and keeps every old key', async () => {
    const { id } = await board.owner.createProject({ key: 'VIEJO', name: 'Viejo', space: 'personal' });
    await fails(board.agent.patchProject('VIEJO', { key: 'LIBRE' }), 'owner_only');
    await board.owner.patchProject('VIEJO', { key: 'MEDIO' });
    await fails(board.owner.project('VIEJO'), 'not_found');
    const main = await board.agent.createTask({ project: 'MEDIO', title: 'Una' });
    const sub = await board.agent.createTask({ parent: main.key, title: 'Paso' });
    await fails(board.owner.patchProject('MEDIO', { key: 'FARO' }), 'duplicate');
    await board.owner.patchProject('MEDIO', { key: 'NOVO' });
    expect((await board.agent.task('MEDIO-2')).task).toMatchObject({ id: sub.id, key: 'NOVO-2', parent: { key: 'NOVO-1' }, former_keys: ['MEDIO-2'], updated_at: sub.updated_at });
    expect((await board.agent.project('medio')).project).toMatchObject({ id, key: 'NOVO' });
    expect((await board.agent.createTask({ project: 'MEDIO', title: 'Otra' })).key).toBe('NOVO-3');
    await fails(board.owner.createProject({ key: 'MEDIO', name: 'Otro', space: 'personal' }), 'duplicate');
    await board.owner.patchProject('NOVO', { key: 'MEDIO' });
    expect((await board.agent.task('NOVO-1')).task).toMatchObject({ key: 'MEDIO-1', former_keys: ['NOVO-1'] });
  });

  it('brings a task from another tool with its key and its day', async () => {
    const at = '2026-02-03T10:00:00.000Z';
    const bring = (body: object, when = at, token = board.ownerToken) =>
      fetch(`${board.server.url}/api/v1/tasks`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID(), 'x-at': when }, body: JSON.stringify({ project: 'FARO', title: 'Traída', ...body }) });
    const made = (await (await bring({ former_keys: ['ANT-7'] })).json()) as { id: string };
    expect((await board.agent.task('ANT-7')).task).toMatchObject({ id: made.id, created_at: at, updated_at: at, former_keys: ['ANT-7'] });
    expect((await board.agent.search('ANT-7'))[0]).toMatchObject({ id: made.id });
    expect((await bring({ former_keys: ['ANT-7'] })).status).toBe(409);
    expect((await bring({ former_keys: ['OTR-9'] })).status).toBe(409);
    expect((await bring({}, at, board.agentToken)).status).toBe(403);
    expect((await bring({}, '2999-01-01T00:00:00Z')).status).toBe(400);
    await fails(board.agent.createTask({ project: 'FARO', title: 'x', former_keys: ['ANT-8'] }), 'owner_only');
    await fails(board.owner.createProject({ key: 'ANT', name: 'Choca', space: 'personal' }), 'duplicate');
  });
});

describe('what an agent can see', () => {
  it('hides a closed space in every door', async () => {
    const hidden = await board.owner.createTask({ project: 'EMP', title: 'Palabraclave interna', description: 'Detalle palabraclave' });
    const task = await add('Visible');
    await board.owner.blockTask(task.key, { by: hidden.key });
    await fails(board.agent.task(hidden.key), 'not_found');
    await fails(board.agent.project('EMP'), 'not_found');
    await fails(board.agent.document(hidden.document_id), 'not_found');
    await fails(board.agent.createTask({ project: 'EMP', title: 'x' }), 'not_found');
    expect((await board.agent.spaces()).map((x) => x.slug)).toEqual(['freelance', 'personal']);
    expect(await board.agent.search('palabraclave')).toEqual([]);
    expect(await board.owner.search('palabraclave')).not.toEqual([]);
    expect((await board.agent.task(task.key)).task.block).toMatchObject({ by: null, by_hidden: true });
    for (const answer of [board.agent.projects(), board.agent.overview(), board.agent.tasks(), board.agent.history({ limit: 200 })]) {
      expect(JSON.stringify(await answer)).not.toMatch(/Palabraclave|EMP|Secreto/);
    }
  });

  it('keeps the owner tools for the owner', async () => {
    await fails(board.agent.tokens(), 'owner_only');
    await fails(board.agent.pairingCode(), 'owner_only');
    await fails(board.agent.createToken({ kind: 'agent', name: 'Otro' }), 'owner_only');
    await fails(board.agent.patchSpace('company', { agents_can_read: true }), 'owner_only');
    await fails(board.agent.fingerprint(), 'owner_only');
    await fails(board.agent.createBackup(), 'owner_only');
    await fails(board.agent.setPassphrase({ passphrase: 'una-frase-bien-larga' }), 'owner_only');
  });
});

describe('texts', () => {
  it('joins edits of different parts and keeps both sides of a clash', async () => {
    const { document_id: id } = await add('Texto', { description: 'Uno\n\nDos\n\nTres' });
    await board.owner.saveDocument(id, { base_version: 1, body: 'Uno A\n\nDos\n\nTres' });
    const merged = await board.owner.saveDocument(id, { base_version: 1, body: 'Uno\n\nDos\n\nTres B' });
    expect(merged).toMatchObject({ body: 'Uno A\n\nDos\n\nTres B', merged: true, version: 3 });
    const clash = await fails(board.owner.saveDocument(id, { base_version: 1, body: 'Uno C\n\nDos\n\nTres' }), 'version_conflict');
    expect(clash.status).toBe(409);
    expect(clash.details).toMatchObject({ current_version: 3, current_body: 'Uno A\n\nDos\n\nTres B', base_body: 'Uno\n\nDos\n\nTres' });
    const versions = await board.owner.versions(id);
    const lost = versions.find((x) => x.state === 'conflict')!;
    expect((await board.owner.version(id, lost.id)).body).toBe('Uno C\n\nDos\n\nTres');
    expect((await board.owner.restoreVersion(id, lost.id)).body).toBe('Uno C\n\nDos\n\nTres');
  });

  it('lets agents edit by parts, unless the page is locked', async () => {
    const page = await board.owner.createPage('FARO', { title: 'Guía', body: '# Uno\n\nhola\n\n# Dos\n\nfin' });
    await fails(board.agent.saveDocument(page.document_id, { base_version: 1, body: 'todo nuevo' }), 'agents_edit_by_parts');
    expect((await board.agent.editDocument(page.document_id, { op: 'append', heading: 'Uno', text: '- dato', note: 'Hecho: dato. Sigue: nada.' })).body).toBe('# Uno\n\nhola\n\n- dato\n\n# Dos\n\nfin');
    expect((await board.agent.project('FARO')).project.note?.text).toBe('Hecho: dato. Sigue: nada.');
    await fails(board.agent.editDocument(page.document_id, { op: 'replace', find: 'no está', replace: 'x' }), 'anchor_missing');
    await fails(board.agent.patchPage(page.id, { locked: true }), 'owner_only');
    await board.owner.patchPage(page.id, { locked: true });
    await fails(board.agent.editDocument(page.document_id, { op: 'append', text: 'x' }), 'page_locked');
  });

  it('says the line, the reason and the way out when a text is not valid', async () => {
    const error = await fails(add('HTML', { description: 'bien\n\n<!-- orden oculta -->' }), 'dialect');
    expect(error).toMatchObject({ status: 422, details: { issues: [{ line: 3 }] } });
    await fails(add('invisible\u200Bsi'), 'hidden_character');
  });
});

describe('activity', () => {
  it('marks a note as old when commits come after it', async () => {
    const task = await add('Con código');
    await board.agent.noteTask(task.key, 'Hecho: nada. Sigue: todo.');
    const repo = await board.owner.linkRepo('FARO', { machine: 'uno', path: '/repos/faro' });
    const commits = [
      { sha: 'a'.repeat(40), title: `feat: algo ${task.key}`, keys: [task.key], at: new Date(Date.now() + 1000).toISOString() },
      { sha: 'b'.repeat(40), title: 'chore: sin clave', at: '2026-01-01T10:00:00-03:00' },
    ];
    expect(await board.agent.sendCommits({ repo_id: repo.id, commits })).toEqual({ added: 2 });
    expect(await board.agent.sendCommits({ repo_id: repo.id, commits })).toEqual({ added: 0 });
    expect((await board.owner.task(task.key)).left).toMatchObject({ state: 'stale', commits_after: 1 });
    expect(await board.agent.heartbeat({ machine: 'uno', repos: 1 })).toMatchObject({ late: false });
    expect((await board.owner.overview()).collectors).toHaveLength(1);
  });

  it('does not count setting a project up as work on it', async () => {
    const find = async () => (await board.owner.overview()).projects.find((p) => p.project.key === 'NUEVO')!;
    const { id: space } = (await board.owner.spaces())[0]!;
    await board.owner.createProject({ space, key: 'NUEVO', name: 'Nuevo' });
    const repo = await board.owner.linkRepo('NUEVO', { machine: 'uno', path: '/repos/nuevo' });
    expect(await find()).toMatchObject({ last_activity_at: null, left: { state: 'none' } });
    const at = '2026-01-01T13:00:00.000Z';
    await board.owner.sendCommits({ repo_id: repo.id, commits: [{ sha: 'c'.repeat(40), title: 'feat: algo', at }] });
    expect(await find()).toMatchObject({ last_activity_at: at, last_commit_at: at });
    await board.owner.noteProject('NUEVO', 'Hecho: algo. Sigue: otra cosa.');
    expect((await find()).last_activity_at).not.toBe(at);
  });
});
