import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { findIcons, iconScore, projectName, readCommits, words } from '../src/index.ts';

let folder: string;
let repo: string;
const put = (path: string, content = 'x') => {
  mkdirSync(dirname(join(folder, path)), { recursive: true });
  writeFileSync(join(folder, path), content);
};
const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } });

beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), 'task-board-connectors-'));
  repo = join(folder, 'el-faro');
  mkdirSync(repo);
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

it('splits names and prefers the app icon', () => {
  expect(words('AcmeLogo-white@2x')).toEqual(['acme', 'logo', 'white', '2x']);
  const project = projectName('my-acme-app');
  const score = (path: string) => iconScore(path, project)!;
  expect(score('Assets.xcassets/AppIcon.appiconset/icon.png')).toBeGreaterThan(score('public/favicon.ico'));
  expect(score('public/favicon.ico')).toBeGreaterThan(score('public/logo-white.png'));
  expect(iconScore('photo.png', project)).toBeNull();
});

it('finds up to three logos and never leaves the folder', async () => {
  put('el-faro/public/favicon.ico');
  put('el-faro/public/logo-faro.png');
  put('el-faro/public/logo-white.png');
  put('el-faro/assets/icon.png');
  put('el-faro/node_modules/x/icon.png');
  put('el-faro/icon-big.png', 'x'.repeat(1024 * 1024 + 1));
  put('outside/faro-icon-1024.png');
  symlinkSync(join(folder, 'outside'), join(repo, 'linked'));
  symlinkSync(join(folder, 'outside/faro-icon-1024.png'), join(repo, 'icon-faro.png'));
  expect((await findIcons(repo)).map((path) => basename(path))).toEqual(['logo-faro.png', 'icon.png', 'favicon.ico']);
});

it('reads the commits of the owner with their task keys', async () => {
  expect(await readCommits(join(folder, 'outside'))).toBeNull();
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'me@example.com');
  git('config', 'user.name', 'Me');
  process.env.GIT_COMMITTER_DATE = '2020-01-01T10:00:00Z';
  for (const title of ['first', 'last before a long pause']) git('commit', '-q', '--allow-empty', '-m', title);
  delete process.env.GIT_COMMITTER_DATE;
  expect((await readCommits(repo))!.map(({ title }) => title)).toEqual(['last before a long pause']);
  git('commit', '-q', '--allow-empty', '-m', 'feat: lamp FARO-2', '-m', 'Also closes FARO-3, not X-ray.');
  git('commit', '-q', '--allow-empty', '--author=Other <other@example.com>', '-m', 'from someone else');
  git('switch', '-q', '-c', 'side');
  git('commit', '-q', '--allow-empty', '-m', 'on another branch');
  git('switch', '-q', 'main');
  const commits = await readCommits(repo);
  expect(commits!.map(({ title, keys }) => [title, keys]).sort()).toEqual([['feat: lamp FARO-2', ['FARO-2', 'FARO-3']], ['on another branch', []]]);
});
