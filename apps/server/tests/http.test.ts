import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { copyHeaders, createClient, newId } from '@task-board/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { webApp } from '../src/web.ts';
import { fails, png, server, testBoard, type TestBoard } from './helpers.ts';

const { initialize, rescuePairing, restore, startServer } = server;

let board: TestBoard;
beforeAll(async () => {
  board = await testBoard();
  await board.owner.createProject({ key: 'FARO', name: 'El Faro', space: 'personal' });
});
afterAll(() => board.close());

const get = (path: string, headers: Record<string, string> = {}) => fetch(`${board.server.url}${path}`, { headers });
const auth = () => ({ authorization: `Bearer ${board.ownerToken}` });

describe('the door', () => {
  it('answers health without a key and nothing else', async () => {
    expect(await createClient({ url: board.server.url }).health()).toMatchObject({ ok: true });
    await fails(createClient({ url: board.server.url }).projects(), 'unauthorized');
    expect((await get('/api/v1/nada', auth())).status).toBe(404);
  });

  it('rejects pages from other sites and frames without origin', async () => {
    for (const origin of ['null', 'https://example.com']) expect((await get('/api/v1/me', { ...auth(), origin })).status).toBe(403);
    expect((await get('/api/v1/me', { ...auth(), origin: board.server.url })).status).toBe(200);
    const app = await get('/api/v1/nada', { ...auth(), origin: 'tauri://localhost' });
    expect([app.status, app.headers.get('access-control-allow-origin')]).toEqual([404, 'tauri://localhost']);
  });

  it('repeats the answer of a repeated request and refuses the key for another one', async () => {
    const send = (title: string, key?: string) =>
      fetch(`${board.server.url}/api/v1/tasks`, { method: 'POST', headers: { ...auth(), ...(key && { 'idempotency-key': key }) }, body: JSON.stringify({ project: 'FARO', title }) });
    const key = newId();
    const [first, second] = [await (await send('Única', key)).json(), await (await send('Única', key)).json()];
    expect(second).toEqual(first);
    expect((await board.owner.tasks()).filter((x) => x.title === 'Única')).toHaveLength(1);
    expect((await send('Otra', key)).status).toBe(409);
    expect((await send('Sin llave')).status).toBe(400);
  });

  it('closes a pairing code after five bad tries, and after one use', async () => {
    const guest = createClient({ url: board.server.url });
    const { code } = await board.owner.pairingCode();
    for (let i = 0; i < 5; i++) await fails(guest.pair({ code: 'AAAA-AAAA', device_name: 'x' }), 'pairing_failed');
    await fails(guest.pair({ code, device_name: 'x' }), 'pairing_failed');
    const next = await board.owner.pairingCode();
    const { token } = await guest.pair({ code: next.code.toLowerCase().replace('-', ' '), device_name: 'Celular' });
    await fails(guest.pair({ code: next.code, device_name: 'x' }), 'pairing_failed');
    const phone = createClient({ url: board.server.url, token });
    expect(await phone.me()).toMatchObject({ owner: true });
    await board.owner.revokeToken((await board.owner.tokens()).find((x) => x.name === 'Celular')!.id);
    await fails(phone.me(), 'unauthorized');
  });

  it('gives a device back right after taking it away', async () => {
    const code = await board.owner.pairingCode();
    const { token } = await createClient({ url: board.server.url }).pair({ code: code.code, device_name: 'Otra' });
    const other = createClient({ url: board.server.url, token });
    const { token_id } = await other.me();
    await fails(board.agent.restoreToken(token_id), 'owner_only');
    await board.owner.revokeToken(token_id);
    await fails(other.me(), 'unauthorized');
    await board.owner.restoreToken(token_id);
    expect((await other.me()).token_id).toBe(token_id);
    await board.owner.revokeToken(token_id);
  });

  it('changes the limits at once and keeps them', async () => {
    await fails(board.agent.setLimits({ image: 1024 * 1024 }), 'owner_only');
    expect(await board.owner.setLimits({ video: 100 * 1024 * 1024 })).toMatchObject({ video: 100 * 1024 * 1024, file: 100 * 1024 * 1024 });
    expect((await board.agent.me()).limits.video).toBe(100 * 1024 * 1024);
    expect(JSON.parse(readFileSync(join(board.data, 'config.json'), 'utf8'))).toMatchObject({ limits: { video: 100 * 1024 * 1024 } });
    await board.owner.setLimits({ video: 200 * 1024 * 1024 });
  });

  it('serves the web app without a key, and only its own files', async () => {
    const web = join(board.folder, 'web');
    mkdirSync(join(web, 'assets'), { recursive: true });
    writeFileSync(join(web, 'index.html'), '<title>Hola</title>');
    writeFileSync(join(web, 'assets', 'a.js'), '1');
    writeFileSync(join(board.folder, 'secret.js'), '2');
    const page = webApp(web);
    const home = (await page('/', true))!;
    expect([home.headers.get('content-encoding'), home.headers.get('cache-control')]).toEqual(['gzip', 'no-cache']);
    expect(home.headers.get('content-security-policy')).toContain("script-src 'self';");
    expect((await page('/assets/a.js', false))!.headers.get('cache-control')).toContain('immutable');
    for (const path of ['/../secret.js', '/nada.html', '/assets']) expect(await page(path, false)).toBeNull();
    // A closed home lets its pages ask the new one for the proof, and nothing else.
    let next: string | null = null;
    const closed = webApp(web, () => next);
    expect((await closed('/', false))!.headers.get('content-security-policy')).toContain("connect-src 'self';");
    next = 'https://nueva.example.ts.net';
    expect((await closed('/', false))!.headers.get('content-security-policy')).toContain("connect-src 'self' https://nueva.example.ts.net;");
  });

  it('does not open a folder twice', async () => {
    await expect(startServer({ data: board.data, port: 0 })).rejects.toMatchObject({ code: 'server_running' });
    await expect(rescuePairing(board.data)).rejects.toThrow(/Hay un servidor/);
    expect(() => initialize(board.data, 'x')).toThrow(/ya tiene un tablero/);
  });
});

describe('attachments', () => {
  const upload = (data: Uint8Array<ArrayBuffer> | string, name: string, more: object = {}) =>
    board.agent.upload(typeof data === 'string' ? new TextEncoder().encode(data) : data, { space: 'personal', name, alt: 'Una prueba', ...more });
  const link = async (id: string, mode?: 'run') => (await board.owner.signLinks({ items: [{ id, ...(mode && { mode }) }] }))[0]!.path;

  it('reads the kind and size from the content, and saves a repeated file once', async () => {
    const one = await upload(png(640, 480), 'foto.txt');
    const two = await upload(png(640, 480), 'otra.png');
    expect(one).toMatchObject({ kind: 'image', mime: 'image/png', width: 640, height: 480 });
    expect(two.sha256).toBe(one.sha256);
    expect(readdirSync(join(board.data, 'tmp'))).toEqual([]);
    const response = await get(await link(one.id));
    expect(Buffer.from(await response.arrayBuffer())).toEqual(Buffer.from(png(640, 480)));
    expect(response.headers.get('content-security-policy')).toContain('sandbox');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('shows the logo found, the best one when there are several', async () => {
    const { id } = await board.owner.createProject({ space: 'personal', key: 'LOGO', name: 'Logos' });
    const ids = [];
    for (const n of [64, 65, 66]) ids.push((await upload(png(n, n), `${n}.png`, { use: 'logo' })).id);
    const source = async () => (await board.owner.project(id)).project.icon.source;
    const { version } = await board.agent.setAutoIcon(id, ids.slice(0, 1));
    expect(await source()).toBe('found');
    // The first is the same, and the others still count as a change.
    expect((await board.agent.setAutoIcon(id, ids)).version).toBe(version + 1);
    expect((await board.agent.setAutoIcon(id, ids)).version).toBe(version + 1);
    expect((await board.owner.project(id)).project.icon).toMatchObject({ source: 'found', attachment_id: ids[0] });
    await board.owner.setIcon(id, { attachment_id: ids[1]! });
    expect(await source()).toBe('chosen');
    await board.owner.setIcon(id, { initials: true });
    expect(await source()).toBe('none');
    await board.agent.setAutoIcon(id, ids.slice(0, 1));
    expect(await source()).toBe('none');
    await board.owner.setIcon(id, {});
    expect(await source()).toBe('found');
  });

  it('serves parts of a file, as a video player asks', async () => {
    const path = await link((await upload(png(1, 1, 'abcdefgh'), 'x.png')).id);
    const part = await get(path, { range: 'bytes=-3' });
    expect([part.status, part.headers.get('content-range'), await part.text()]).toEqual([206, 'bytes 38-40/41', 'fgh']);
    expect(await (await get(path, { range: 'bytes=33-34' })).text()).toBe('ab');
    expect((await get(path, { range: 'bytes=99-' })).status).toBe(416);
  });

  it('accepts links only as they were signed', async () => {
    const path = await link((await upload('<p>Hola</p><script>1</script>', 'a.html')).id);
    expect((await get(path)).status).toBe(200);
    expect((await get(path.replace('m=rest', 'm=run'))).status).toBe(400);
    expect((await get(path.replace(/e=\d+/, 'e=1'))).status).toBe(400);
    expect((await get(path.split('?')[0]!)).status).toBe(400);
  });

  it('shows a frame at rest, runs it only for the owner and reads it as text', async () => {
    const frame = await upload('<h1>Horas</h1><p>Lunes</p><script>document.title = 1</script>', 'horas.html');
    expect(frame).toMatchObject({ kind: 'html', has_scripts: true });
    const rest = await get(await link(frame.id));
    expect(rest.headers.get('content-security-policy')).toContain('sandbox');
    expect(rest.headers.get('content-security-policy')).not.toContain('allow-scripts');
    expect((await get(await link(frame.id, 'run'))).headers.get('content-security-policy')).toContain('allow-scripts');
    await fails(board.agent.signLinks({ items: [{ id: frame.id, mode: 'run' }] }), 'owner_only');
    expect((await board.agent.attachmentText(frame.id)).text).toMatch(/Horas[\s\S]*Lunes/);
    await fails(upload('<p>x</p><!-- oculto -->', 'b.html'), 'frame_rejected');
  });

  it('refuses what it should before saving it', async () => {
    await fails(upload(png(1, 1), 'x.png', { alt: '' }), 'alt_required');
    await fails(upload('', 'x.png'), 'empty_file');
    await fails(upload('hola', 'logo.png', { use: 'logo' }), 'not_an_image');
    await fails(upload(png(1, 1), 'x.png', { space: 'company' }), 'not_found');
    const big = new Uint8Array(27 * 1024 * 1024);
    big.set(png(1, 1));
    await fails(upload(big, 'grande.png'), 'too_large');
    expect(readdirSync(join(board.data, 'tmp'))).toEqual([]);
  });

  it('ties a file to the texts that show it', async () => {
    const photo = await upload(png(3, 3), 'p.png');
    const task = await board.agent.createTask({ project: 'FARO', title: 'Con foto', description: `![Una prueba](attachment:${photo.id})` });
    expect((await board.agent.task(task.key)).attachments.map((x) => x.id)).toEqual([photo.id]);
    await fails(board.agent.createTask({ project: 'FARO', title: 'x', description: `![a](attachment:${newId()})` }), 'attachment_unknown');
  });
});

describe('live changes', () => {
  async function listen(since: number, token: string, until: (text: string) => boolean): Promise<string> {
    const response = await get(`/api/v1/events?since=${since}`, { authorization: `Bearer ${token}` });
    let text = '';
    const decoder = new TextDecoder();
    for await (const part of response.body!) {
      text += decoder.decode(part as Uint8Array, { stream: true });
      if (until(text)) break;
    }
    return text;
  }

  it('sends what was missed and what comes next, without closed spaces', async () => {
    const { seq } = await board.owner.me();
    await board.owner.createProject({ key: 'EMP', name: 'Cerrado', space: 'company' });
    await board.owner.createTask({ project: 'FARO', title: 'Antes' });
    const heard = listen(seq, board.agentToken, (text) => text.includes('Después'));
    setTimeout(() => void board.owner.createTask({ project: 'FARO', title: 'Después' }), 100);
    const text = await heard;
    expect(text).toContain('Antes');
    expect(text).not.toContain('Cerrado');
  });

  it('asks to load everything again when the numbers do not fit', async () => {
    expect(await listen(999_999, board.ownerToken, (text) => text.includes('\n\n'))).toContain('event: reset');
  });
});

describe('copies', () => {
  const passphrase = 'una frase larga de prueba';
  const daily = () => readdirSync(join(board.copies, 'daily')).filter((name) => name.endsWith('.age')).sort();

  it('asks for a passphrase before a daily copy', async () => {
    await fails(board.owner.createBackup(), 'backup_passphrase');
    expect(await board.owner.backupState()).toMatchObject({ configured: true, passphrase: false, last_ok_at: null, error: 'Falta la contraseña de las copias.' });
  });

  it('restores every form in another folder with the same fingerprints', async () => {
    await board.owner.setPassphrase({ passphrase });
    const secrets = readFileSync(join(board.data, 'secrets.json'), 'utf8');
    expect(secrets).not.toMatch(/AGE-SECRET-KEY|una frase larga/);
    expect(statSync(join(board.data, 'secrets.json')).mode & 0o777).toBe(0o600);
    expect((await board.owner.createBackup()).blobs_new).toBeGreaterThan(0);
    expect((await board.owner.createBackup()).blobs_new).toBe(0);
    expect(await board.owner.verifyBackup()).toMatchObject({ ok: true, opened: false });
    expect(await board.owner.verifyBackup(passphrase)).toMatchObject({ ok: true, opened: true });
    for (const [name, phrase] of [['plain', undefined], ['closed', passphrase]] as const) {
      writeFileSync(join(board.folder, name), Buffer.from(await (await board.owner.singleBackup(phrase)).arrayBuffer()));
    }
    const before = await board.owner.fingerprint();

    for (const [name, source] of [['plain', join(board.folder, 'plain')], ['single', join(board.folder, 'closed')], ['daily', board.copies]] as const) {
      const target = join(board.folder, `restored-${name}`);
      expect((await restore(source, target, name === 'plain' ? {} : { passphrase })).fingerprint).toEqual(before);
      expect(existsSync(join(target, 'secrets.json'))).toBe(name !== 'plain');
      const server = await startServer({ data: target, port: 0 });
      try {
        // The paired devices keep working: nobody has to start over.
        const owner = createClient({ url: server.url, token: board.ownerToken });
        expect(await owner.fingerprint()).toEqual(before);
        const photo = (await owner.task((await owner.search('Con foto'))[0]!.task_key!)).attachments[0]!;
        const bytes = Buffer.from(await (await owner.attachmentContent(photo.id)).arrayBuffer());
        expect(createHash('sha256').update(bytes).digest('hex')).toBe(photo.sha256);
      } finally {
        await server.close();
      }
    }
    expect(readdirSync(join(board.data, 'tmp'))).toEqual([]);
  });

  it('opens old copies with a new passphrase, and no copy with a wrong one', async () => {
    const next = 'otra frase larga de prueba';
    await fails(board.owner.setPassphrase({ passphrase: next, current: 'esta no es la frase' }), 'backup_wrong_passphrase');
    await board.owner.setPassphrase({ passphrase: next, current: passphrase });
    await board.owner.createBackup();
    const wrong = join(board.folder, 'wrong');
    await expect(restore(board.copies, wrong, { passphrase })).rejects.toMatchObject({ code: 'backup_wrong_passphrase' });
    expect(existsSync(wrong)).toBe(false);
    await expect(restore(board.copies, board.data, { passphrase })).rejects.toMatchObject({ code: 'target_not_empty' });
    await board.owner.setPassphrase({ passphrase, current: next });
  });

  it('says when the newest daily copy is damaged, and brings the one before only when asked', async () => {
    // The copies keep the key of the last daily copy, made with the other passphrase.
    await board.owner.createBackup();
    const newest = daily().at(-1);
    const late = join(board.copies, 'daily', '2099-01-01T030000Z');
    const damaged = readFileSync(join(board.copies, 'daily', newest!));
    damaged[damaged.length - 40]! ^= 1;
    writeFileSync(`${late}.tbk.age`, damaged);
    copyFileSync(join(board.copies, 'daily', newest!.replace('.tbk.age', '.json')), `${late}.json`);
    try {
      const target = join(board.folder, 'restored-damaged');
      const error = await restore(board.copies, target, { passphrase }).catch((x: unknown) => x);
      expect(error).toMatchObject({ code: 'backup_day_damaged', details: { copy: '2099-01-01T030000Z', previous: newest!.replace('.tbk.age', '') } });
      expect(existsSync(target)).toBe(false);
      expect((await restore(board.copies, target, { passphrase, copy: newest!.replace('.tbk.age', '') })).copy).toBe(newest!.replace('.tbk.age', ''));
      rmSync(target, { recursive: true });
    } finally {
      rmSync(`${late}.tbk.age`);
      rmSync(`${late}.json`);
    }
  });

  it('keeps 7 days and 6 weeks, and only the attachments they need', async () => {
    const [source] = daily();
    for (let day = 1; day <= 60; day++) {
      const name = `${new Date(Date.now() - day * 86_400_000).toISOString().slice(0, 10)}T030000Z`;
      copyFileSync(join(board.copies, 'daily', source!), join(board.copies, 'daily', `${name}.tbk.age`));
      writeFileSync(join(board.copies, 'daily', `${name}.json`), JSON.stringify({ format: 1, size: 1, blobs: [] }));
    }
    writeFileSync(join(board.copies, 'blobs', `${'0'.repeat(64)}.age`), 'old');
    await board.owner.createBackup();
    expect(daily().length).toBeGreaterThanOrEqual(11);
    expect(daily().length).toBeLessThanOrEqual(13);
    expect((await board.owner.backupState()).copies).toHaveLength(daily().length);
    expect(existsSync(join(board.copies, 'blobs', `${'0'.repeat(64)}.age`))).toBe(false);
    expect(await board.owner.verifyBackup(passphrase)).toMatchObject({ ok: true, opened: true });
  });

  it('changes the place of the copies after trying it, and goes back', async () => {
    const other = join(board.folder, 'other-copies');
    await fails(board.owner.setBackupPlace(join(board.data, 'x')), 'backup_inside');
    await fails(board.owner.setBackupPlace('x/y'), 'backup_address');
    await fails(board.owner.setBackupPlace('sftp://'), 'backup_address');
    expect(await board.owner.setBackupPlace(other)).toMatchObject({ copies: [], last_ok_at: null, places: [{ address: board.copies, on: false }, { address: other, on: true }] });
    await board.owner.createBackup();
    const state = await board.owner.setBackupPlace(board.copies);
    expect(state.copies.length).toBeGreaterThan(8);
    expect(state.last_ok_at).toBe(state.copies.at(-1));
    expect(state.places.map((place) => place.on)).toEqual([true, false]);
    await fails(board.agent.backupState(), 'owner_only');
  });

  it('turns off and on, and keeps the hour, the weeks and the limit', async () => {
    const before = await board.owner.backupState();
    expect(before).toMatchObject({ on: true, weeks: 6, kept: false });
    expect(before.size).toBeGreaterThan(0);
    await fails(board.agent.patchBackups({ on: false }), 'owner_only');
    await fails(board.owner.patchBackups({ hour: 24 }), 'invalid');
    expect(await board.owner.patchBackups({ on: false, hour: 13, weeks: 2, max_gb: 3, kept: true })).toMatchObject({ on: false, hour: 13, weeks: 2, max_bytes: 3e9, kept: true, copies: before.copies });
    expect(await board.owner.patchBackups({ on: true, weeks: 6, kept: false })).toMatchObject({ on: true, configured: true, hour: 13 });
    expect(JSON.parse(readFileSync(join(board.data, 'config.json'), 'utf8'))).toMatchObject({ backup: { off: false, hour: 13, maxGb: 3 } });
  });

  it('gives the file with everything once, says how it goes, and only with the passphrase of the copies', async () => {
    await fails(board.owner.checkPassphrase('esta no es'), 'backup_wrong_passphrase');
    expect(await board.owner.checkPassphrase(passphrase)).toEqual({ ok: true });
    await fails(board.owner.singleBackupLink('esta no es la frase'), 'backup_wrong_passphrase');
    const link = await board.owner.singleBackupLink(passphrase);
    expect(await board.owner.singleBackupState(link.id)).toEqual({ done: 0, total: link.size, state: 'waiting' });
    const got = await (await fetch(`${board.server.url}${link.path}`)).arrayBuffer();
    expect(got.byteLength).toBeGreaterThan(link.size);
    expect(await board.owner.singleBackupState(link.id)).toEqual({ done: link.size, total: link.size, state: 'done' });
    expect((await fetch(`${board.server.url}${link.path}`)).status).toBe(404);
    const stopped = await board.owner.singleBackupLink(passphrase);
    await board.owner.stopSingleBackup(stopped.id);
    expect((await fetch(`${board.server.url}${stopped.path}`)).status).toBe(404);
    expect(readdirSync(join(board.data, 'tmp'))).toEqual([]);
  });

  it('never writes in the empty folder of a disk that is away', async () => {
    const away = `${board.copies}-away`;
    renameSync(board.copies, away);
    mkdirSync(board.copies);
    await fails(board.owner.createBackup(), 'backup_gone');
    expect(readdirSync(board.copies)).toEqual([]);
    rmSync(board.copies, { recursive: true });
    renameSync(away, board.copies);
    await board.owner.createBackup();
    writeFileSync(join(board.folder, 'a file'), '');
    await fails(board.owner.setBackupPlace(join(board.folder, 'a file', 'x')), 'backup_folder');
  });

  it('gives the single file once, and brings it back in an empty board', async () => {
    const { path, name } = await board.owner.singleBackupLink(passphrase);
    expect(name).toMatch(/^tablero-\d{4}-\d\d-\d\d\.tbk\.age$/);
    const file = await (await fetch(board.server.url + path)).blob();
    expect((await fetch(board.server.url + path)).status).toBe(404);
    const plain = await (await board.owner.singleBackup()).blob();
    const daily = new Blob([readFileSync(join(board.copies, 'daily', readdirSync(join(board.copies, 'daily')).find((x) => x.endsWith('.age'))!))]);
    const before = await board.owner.fingerprint();

    const data = join(board.folder, 'new-home');
    const { code } = initialize(data, 'Nuevo');
    const server = await startServer({ data, port: 0 });
    try {
      const { token } = await createClient({ url: server.url }).pair({ code, device_name: 'Equipo nuevo' });
      const fresh = createClient({ url: server.url, token });
      const bring = (body: Blob, phrase?: string) => fetch(`${server.url}/api/v1/restore`, { method: 'POST', body, headers: { authorization: `Bearer ${token}`, ...copyHeaders(phrase) } });
      await fails(board.owner.checkCopy(new Blob(['nada'])), 'backup_unknown');
      await fails(fresh.checkCopy(file.slice(0, 4096)), 'backup_passphrase');
      await fails(fresh.checkCopy(file, 'esta no es, ñandú'), 'backup_wrong_passphrase');
      await fails(fresh.checkCopy(daily), 'backup_part');
      expect((await fresh.checkCopy(plain)).projects).toBeGreaterThan(0);
      const checked = await fresh.checkCopy(file, passphrase);
      expect(checked.created_at).toMatch(/^20/);
      // It says where it was saved and how much room is left here, to compare before sending it.
      expect(checked.home).toEqual(expect.any(String));
      expect(checked.free).toBeGreaterThan(0);
      // A copy cut on its way, closed or not, says so and changes nothing.
      const failure = async (body: Blob, phrase?: string) => ((await (await bring(body, phrase)).json()) as { error: { code: string } }).error.code;
      expect(await failure(file.slice(0, file.size - 100), passphrase)).toBe('backup_cut');
      expect(await failure(file.slice(0, Math.floor(file.size / 2)), passphrase)).toBe('backup_cut');
      expect(await failure(plain.slice(0, Math.floor(plain.size / 2)))).toBe('backup_cut');
      // One damaged well before its end is not a cut one.
      const flipped = new Uint8Array(await file.arrayBuffer());
      flipped[70_000]! ^= 1;
      expect(await failure(new Blob([flipped]), passphrase)).toBe('backup_damaged');
      expect((await fresh.me()).actor.name).toBe('Nuevo');
      const answer = await bring(file, passphrase);
      expect(await answer.json()).toMatchObject({ projects: (await board.owner.overview()).projects.length });
      // The device that brought it and the ones that were in it all enter.
      const me = await fresh.me();
      expect(me).toMatchObject({ owner: true, actor: { name: 'Dueño' }, instance_id: before.instance_id });
      const { tables, blobs } = await createClient({ url: server.url, token: board.ownerToken }).fingerprint();
      expect(blobs).toEqual(before.blobs);
      expect(tables.tasks).toEqual(before.tables.tasks);
      expect((await bring(file, passphrase)).status).toBe(409);
      expect(readdirSync(join(data, 'tmp'))).toEqual([]);
    } finally {
      await server.close();
    }
  });

  it('pauses the copies of a restored board until a place is chosen', async () => {
    const seen = () => readdirSync(board.copies, { recursive: true, withFileTypes: true }).filter((x) => x.isFile()).map((x) => `${x.name} ${statSync(join(x.parentPath, x.name)).mtimeMs}`).sort();
    const file = await (await board.owner.singleBackup(passphrase)).blob();
    writeFileSync(join(board.folder, 'moving'), Buffer.from(await file.arrayBuffer()));
    // This one has no configuration inside, and its server starts with the old place.
    const bare = await testBoard();
    const bareFile = join(board.folder, 'bare');
    await bare.owner.setPassphrase({ passphrase });
    expect(existsSync(join(bare.data, 'config.json'))).toBe(false);
    writeFileSync(bareFile, Buffer.from(await (await bare.owner.singleBackup(passphrase)).arrayBuffer()));
    await bare.close();
    const before = seen();

    const app = join(board.folder, 'paused-app');
    const { code } = initialize(app, 'Nuevo');
    const ways = [
      { name: 'single', from: join(board.folder, 'moving'), token: board.ownerToken },
      { name: 'daily', from: board.copies, token: board.ownerToken },
      { name: 'bare', from: bareFile, token: bare.ownerToken },
      { name: 'app', from: null, token: '' },
    ];
    for (const { name, from, token } of ways) {
      const data = join(board.folder, `paused-${name}`);
      if (from) await restore(from, data, { passphrase });
      let server = await startServer({ data, port: 0, backup: { destination: board.copies } });
      let key = token;
      if (!from) {
        key = (await createClient({ url: server.url }).pair({ code, device_name: 'Equipo nuevo' })).token;
        expect((await fetch(`${server.url}/api/v1/restore`, { method: 'POST', body: file, headers: { authorization: `Bearer ${key}`, ...copyHeaders(passphrase) } })).status).toBe(200);
      }
      // It is still paused after a restart.
      for (let round = 0; round < 2; round++) {
        const owner = createClient({ url: server.url, token: key });
        expect(await owner.backupState()).toMatchObject({ configured: false, passphrase: true, last_ok_at: null });
        await fails(owner.createBackup(), 'backup_unconfigured');
        await server.close();
        server = await startServer({ data, port: 0, backup: { destination: board.copies } });
      }
      expect(seen()).toEqual(before);
      const owner = createClient({ url: server.url, token: key });
      // A restored board only reads until its owner takes it.
      expect((await owner.takeOver({ alone: true })).home.state).toBe('open');
      const own = join(board.folder, `own-${name}`);
      const state = await owner.setBackupPlace(own);
      expect(state).toMatchObject({ configured: true });
      expect(state.places.find((place) => place.on)?.address).toBe(own);
      await owner.createBackup();
      await server.close();
      server = await startServer({ data, port: 0, backup: { destination: board.copies } });
      expect(await createClient({ url: server.url, token: key }).backupState()).toMatchObject({ configured: true, last_ok_at: expect.any(String) });
      await server.close();
    }
    expect(seen()).toEqual(before);
  });

  it('notices a missing and a damaged file', async () => {
    const [one, two] = readdirSync(join(board.copies, 'blobs'));
    const file = join(board.copies, 'blobs', one!);
    const bytes = readFileSync(file);
    writeFileSync(file, Buffer.concat([bytes.subarray(0, -1), Buffer.from([bytes.at(-1)! ^ 1])]));
    expect(await board.owner.verifyBackup(passphrase)).toMatchObject({ ok: false, damaged: [one!.slice(0, 64)] });
    writeFileSync(file, bytes);
    rmSync(join(board.copies, 'blobs', two!));
    expect(await board.owner.verifyBackup()).toMatchObject({ ok: false, missing: [two!.slice(0, 64)] });
    expect((await board.owner.createBackup()).blobs_new).toBe(1);
  });

  it('keeps two boards apart, respects the limit and runs alone when it is due', async () => {
    const data = join(board.folder, 'second');
    const { code } = initialize(data, 'Otro');
    const open = (backup: object) => startServer({ data, port: 0, backup });
    let server = await open({ destination: board.copies });
    const { token } = await createClient({ url: server.url }).pair({ code, device_name: 'x' });
    await createClient({ url: server.url, token }).setPassphrase({ passphrase });
    await fails(createClient({ url: server.url, token }).createBackup(), 'backup_other_board');
    await server.close();
    const own = join(board.folder, 'second-copies');
    rmSync(join(data, 'backup-state.json'));
    server = await open({ destination: own, maxBytes: 1000 });
    await expect.poll(() => createClient({ url: server.url, token }).backupState()).toMatchObject({ error: expect.stringContaining('tope') });
    await server.close();
    rmSync(join(data, 'backup-state.json'));
    server = await open({ destination: own });
    await expect.poll(() => createClient({ url: server.url, token }).backupState()).toMatchObject({ error: null, last_ok_at: expect.any(String) });
    await server.close();
    await expect(open({ destination: join(data, 'inside') })).rejects.toMatchObject({ code: 'backup_inside' });
  });
});
