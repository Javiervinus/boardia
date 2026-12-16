import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { findIcons, readCommits } from '@task-board/connectors';
import { ApiError, type Attachment, type Project } from '@task-board/core';
import type { Session } from './session.ts';

/** Finds the logos again and uploads only the ones the board does not have. */
export async function refreshIcons({ api }: Session, project: string, folder: string): Promise<{ project: Project; options: Attachment[] }> {
  const detail = await api.project(project);
  const options: Attachment[] = [];
  for (const file of await findIcons(folder)) {
    const bytes = new Uint8Array(await readFile(file));
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    if (options.some((option) => option.sha256 === sha256)) continue;
    const name = basename(file);
    try {
      options.push(detail.icon_options.find((option) => option.sha256 === sha256) ?? (await api.upload(bytes, { space: detail.project.space_id, name, alt: name, use: 'logo' })));
    } catch (error) {
      // A file that only looks like an image by its name.
      if (!(error instanceof ApiError) || error.status >= 500) throw error;
    }
  }
  const ids = options.map((option) => option.id);
  if (ids.join() === detail.icon_options.map((option) => option.id).join()) return { project: detail.project, options };
  return { project: await api.setAutoIcon(project, ids), options };
}

/** Sends what git already knows. It runs from a timer, without AI, and repeating it changes nothing. */
export async function collect(session: Session): Promise<{ repos: number; commits: number }> {
  const { api, machine } = session;
  const all = await api.repos();
  const spaces = new Map((await api.spaces()).map((space) => [space.id, space]));
  const projects = new Map((await api.projects()).map((project) => [project.id, project]));
  const checks = session.iconChecks();
  const today = new Date().toISOString().slice(0, 10);
  let repos = 0;
  let commits = 0;
  for (const repo of all) {
    if (repo.machine !== machine || !existsSync(repo.path)) continue;
    repos++;
    const found = await readCommits(repo.path);
    if (found?.length) commits += (await api.sendCommits({ repo_id: repo.id, commits: found })).added;
    const project = projects.get(repo.project_id);
    // With several folders, the one linked first gives the logo.
    const first = all.find((other) => other.project_id === repo.project_id) === repo;
    if (project && first && spaces.get(project.space_id)?.find_icons && checks[project.id] !== today) {
      await refreshIcons(session, project.id, repo.path);
      checks[project.id] = today;
    }
  }
  session.saveIconChecks(checks);
  await api.heartbeat({ machine, repos });
  return { repos, commits };
}
