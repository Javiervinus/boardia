import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { testBoard, type TestBoard } from '../../server/tests/helpers.ts';

const MAIN = fileURLToPath(new URL('../src/main.ts', import.meta.url));
let board: TestBoard;
beforeEach(async () => void (board = await testBoard()));
afterEach(() => board.close());

function run(token: string, ...args: string[]): Promise<{ code: number | null; out: string }> {
  const { CLAUDE_CODE_SESSION_ID: _, ...base } = process.env;
  const child = spawn(process.execPath, [MAIN, ...args], {
    cwd: board.folder,
    env: { ...base, GIT_CEILING_DIRECTORIES: board.folder, TASKBOARD_CONFIG: join(board.folder, 'cli', 'config.json'), TASKBOARD_URL: board.server.url, TASKBOARD_TOKEN: token, TASKBOARD_PROFILE: '', TASKBOARD_SESSION: '' },
  });
  let out = '';
  child.stdout.on('data', (chunk) => (out += chunk));
  child.stderr.on('data', (chunk) => (out += chunk));
  child.stdin.end();
  return new Promise((done) => child.on('close', (code) => done({ code, out })));
}

for (const [who, key] of [['owner', 'ownerToken'], ['agent', 'agentToken']] as const)
  it(`starts an empty board with a project of the ${who}, and an agent sees it`, async () => {
    expect(await run(board[key], 'project', 'add', 'LAMP', 'Lámpara')).toMatchObject({ code: 0 });
    expect(await run(board.agentToken, 'project', 'link', 'LAMP')).toMatchObject({ code: 0 });
    expect(await run(board.agentToken, 'context')).toMatchObject({ code: 0, out: expect.stringContaining('Lámpara') });
  });

it('keeps a first project of the closed folder away from the agents', async () => {
  expect(await run(board.ownerToken, 'project', 'add', 'OFI', 'Oficina', '--space', 'company')).toMatchObject({ code: 0 });
  expect(await run(board.agentToken, 'context', '--project', 'OFI')).toMatchObject({ code: 4 });
});
