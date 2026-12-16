import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { keysIn, type Input } from '@task-board/core';

const run = promisify(execFile);
const DAYS = 30;
export const MAX_COMMITS = 500;

/** Null when git says no: not a repository, no such value. */
export async function git(cwd: string, ...args: string[]): Promise<string | null> {
  try {
    return (await run('git', ['-C', cwd, ...args], { maxBuffer: 64 * 1024 * 1024 })).stdout.trim();
  } catch {
    return null;
  }
}

/**
 * Recent commits of the local branches, newest first, or the last one when the folder has been quiet
 * for longer: "34 days ago" says more than no data. Only the title and the task keys leave the
 * machine, never the code. With an email configured in git it reads only the commits of that person,
 * so the work of a team does not look like progress of the owner.
 */
export async function readCommits(folder: string): Promise<Input<'commits'>['commits'] | null> {
  const email = await git(folder, 'config', 'user.email');
  const read = (...range: string[]) => git(folder, 'log', '--branches', 'HEAD', '--no-merges', ...range, ...(email ? ['--fixed-strings', `--author=<${email}>`] : []), '--format=%H%x1f%aI%x1f%B%x1e');
  const log = (await read(`--since=${DAYS} days ago`, `--max-count=${MAX_COMMITS}`)) || (await read('--max-count=1'));
  if (log === null) return null;
  return log.split('\x1e').flatMap((entry) => {
    const [sha, at, message = ''] = entry.trim().split('\x1f');
    return sha && at ? [{ sha, at, title: message.trim().split('\n')[0]!.slice(0, 1000), keys: keysIn(message).slice(0, 50) }] : [];
  });
}
