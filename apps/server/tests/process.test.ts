import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/** The program as the desktop app runs it: the one file with TASKBOARD_BUNDLE, the source if not. */
const program = process.env.TASKBOARD_BUNDLE ? join(import.meta.dirname, '../../../dist/server/server.mjs') : join(import.meta.dirname, '../src/main.ts');

const run = (...args: string[]) => spawn(process.execPath, [program, ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
const output = (child: ChildProcess) =>
  new Promise<{ code: number | null; out: string; err: string }>((done) => {
    let out = '';
    let err = '';
    child.stdout!.on('data', (text: Buffer) => (out += text));
    child.stderr!.on('data', (text: Buffer) => (err += text));
    child.on('close', (code) => done({ code, out, err }));
  });
const listening = (child: ChildProcess) =>
  new Promise<string>((done, fail) => {
    createInterface({ input: child.stdout! }).on('line', (line) => /https?:\/\/\S+/.test(line) && done(/https?:\/\/\S+/.exec(line)![0]));
    child.on('close', () => fail(new Error('the server stopped before listening')));
  });

describe('the server as a program of its own', () => {
  let folder: string;
  let data: string;
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'task-board-process-'));
    data = join(folder, 'data');
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it('creates a board, answers as that board, keeps the folder for itself and stops with its parent', async () => {
    const created = await output(run('init', '--data', data, '--json'));
    const { code, instance_id } = JSON.parse(created.out) as { code: string; instance_id: string };
    expect(code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);

    const server = run('serve', '--data', data, '--port', '0', '--stop-with-parent');
    const ended = output(server);
    const url = await listening(server);
    expect(await (await fetch(`${url}/healthz`)).json()).toMatchObject({ ok: true, instance_id });
    expect(JSON.parse(readFileSync(join(data, 'server.lock'), 'utf8'))).toMatchObject({ pid: server.pid, port: Number(new URL(url).port), instance: instance_id });

    const second = await output(run('serve', '--data', data, '--port', '0'));
    expect(second.code).toBe(1);
    expect(second.err).toMatch(/Hay un servidor/);

    const asked = Date.now();
    server.stdin!.end();
    expect((await ended).code).toBe(0);
    expect(Date.now() - asked).toBeLessThan(5000);
    expect(existsSync(join(data, 'server.lock'))).toBe(false);
  }, 30_000);

  it('takes over a lock whose number now belongs to another program', async () => {
    const { out } = await output(run('init', '--data', data, '--json'));
    const { instance_id } = JSON.parse(out) as { instance_id: string };
    // A live process that is not this board, and a port where nothing answers.
    const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)']);
    try {
      writeFileSync(join(data, 'server.lock'), JSON.stringify({ pid: other.pid, port: 9, instance: instance_id }));
      const server = run('serve', '--data', data, '--port', '0', '--stop-with-parent');
      const ended = output(server);
      await listening(server);
      server.stdin!.end();
      expect((await ended).code).toBe(0);
    } finally {
      other.kill();
    }
  }, 30_000);
});
