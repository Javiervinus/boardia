import type { CommitSignal, HealthFlag, LeftState, ResumeNote, Space, StatusCategory } from './types.ts';

const DAY = 86_400_000;
export const QUIET_DAYS = 14;
export const COLLECTOR_LATE_HOURS = 26;

export const isOpen = (category: StatusCategory): boolean => category !== 'done' && category !== 'canceled';

/** The folder of every project that does not say one. */
export const USUAL_SPACE = 'personal';

/** The folder for the first project of a board: one the agents can see, whatever the order of the folders. */
export function firstSpace<T extends Pick<Space, 'slug' | 'agents_can_read'>>(spaces: readonly T[]): T | undefined {
  const seen = spaces.filter((space) => space.agents_can_read);
  const list = seen.length ? seen : spaces;
  return list.find((space) => space.slug === USUAL_SPACE) ?? list[0];
}

export interface LeftInput {
  note: ResumeNote | null;
  /** Commits observed after the note, or all of them when there is no note. */
  commitsAfter: number;
  lastCommit: CommitSignal | null;
  lastChange: { title: string | null; at: string } | null;
}

export function leftState({ note, commitsAfter, lastCommit, lastChange }: LeftInput): LeftState {
  if (note) {
    return commitsAfter > 0 && lastCommit ? { state: 'stale', note, commits_after: commitsAfter, last_commit: lastCommit } : { state: 'current', note };
  }
  if (lastCommit && (!lastChange || lastCommit.at >= lastChange.at)) {
    return { state: 'observed', last: { kind: 'commit', title: lastCommit.title, at: lastCommit.at } };
  }
  return lastChange ? { state: 'observed', last: { kind: 'change', ...lastChange } } : { state: 'none' };
}

export interface HealthInput {
  now: Date;
  left: LeftState;
  lastActivityAt: string | null;
  blocked: number;
  overdue: number;
  /** Without a repository there is no health by commits: a list of errands is never «quiet». */
  repo?: boolean;
}

/** Computed on every read and never stored. */
export function projectHealth({ now, left, lastActivityAt, blocked, overdue, repo = true }: HealthInput): HealthFlag[] {
  const flags: HealthFlag[] = [];
  if (overdue) flags.push('overdue');
  if (blocked) flags.push('blocked');
  if (left.state === 'stale') flags.push('stale_note');
  if (!repo) return flags;
  if (!lastActivityAt) flags.push('no_data');
  else flags.push(now.getTime() - Date.parse(lastActivityAt) > QUIET_DAYS * DAY ? 'quiet' : 'moving');
  return flags;
}

/** A marked parent and its marked subtasks count once. */
export function launchCounts(items: { category: StatusCategory }[]): { open: number; done: number; canceled: number } {
  const count = (category: (c: StatusCategory) => boolean) => items.filter((i) => category(i.category)).length;
  return { open: count(isOpen), done: count((c) => c === 'done'), canceled: count((c) => c === 'canceled') };
}

