import type { DueGroup, ReminderKind } from './due.ts';

/** Shapes that the API returns. Dates are UTC in ISO format; `due_date` is a plain day. */
export type ActorKind = 'person' | 'agent' | 'integration';
export type StatusCategory = 'backlog' | 'todo' | 'doing' | 'done' | 'canceled';
export type ProjectStatus = 'active' | 'live' | 'paused';
export type AttachmentKind = 'image' | 'video' | 'html' | 'file';
export type CommentTarget = 'task' | 'project' | 'page';

export interface ActorRef {
  id: string;
  kind: ActorKind;
  name: string;
}

export interface ResumeNote {
  text: string;
  at: string;
  author: ActorRef;
}

export interface CommitSignal {
  sha: string;
  title: string;
  at: string;
  task_key: string | null;
}

/** The four states of "where it was left". The board never makes up a note. */
export type LeftState =
  | { state: 'current'; note: ResumeNote }
  | { state: 'stale'; note: ResumeNote; commits_after: number; last_commit: CommitSignal }
  | { state: 'observed'; last: { kind: 'commit' | 'change'; title: string | null; at: string } }
  | { state: 'none' };

export interface Space {
  id: string;
  slug: string;
  name: string;
  position: string;
  agents_can_read: boolean;
  export_enabled: boolean;
  push_details: boolean;
  find_icons: boolean;
  version: number;
  /** The projects that left with the folder have this same time. */
  archived_at: string | null;
  /** His life, not his work: it is not on the board nor in the work views, unless it is the one chosen. */
  outside_work: boolean;
}

/** A code no new project can take, and whose it is when this key can know. */
export interface TakenKey {
  key: string;
  project_id: string | null;
  name: string | null;
}

/** What is archived, as it would come back: folders with what left with them, and projects that left alone. */
export interface Shelf {
  folders: { id: string; name: string; projects: number; archived_at: string }[];
  projects: { project: Project; tasks: number }[];
}

export interface MovedTasks {
  tasks: Task[];
  /** How many went along with their task. */
  subtasks: number;
}

export interface Status {
  id: string;
  name: string;
  category: StatusCategory;
  position: string;
}

export interface Label {
  id: string;
  name: string;
  icon: string | null;
  color: string | null;
}

export interface ProjectIcon {
  /** `none`: the owner prefers the initials. `initials`: there is nothing to show. `found`: the best logo of the folder, until he picks. */
  source: 'chosen' | 'emoji' | 'found' | 'initials' | 'none';
  attachment_id: string | null;
  emoji: string | null;
}

export interface Project {
  id: string;
  key: string;
  name: string;
  space_id: string;
  space: string;
  summary: string;
  audience: string;
  goal: string;
  status: ProjectStatus;
  position: string;
  icon: ProjectIcon;
  note: ResumeNote | null;
  home_page_id: string | null;
  /** `local`, or the tool its tasks come from. There they are made and here they are read. */
  origin: string;
  /** Null when that tool is not connected yet. */
  connection_id: string | null;
  /** Holds what has no project yet. */
  is_inbox: boolean;
  /** The names and codes it had before: they still find it. Missing in what an older version saved. */
  former?: string[];
  version: number;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
}

export interface ProjectDetail extends ProjectOverview {
  pages: Page[];
  repos: Repo[];
  /** Logos found in the folder, best first. */
  icon_options: Attachment[];
}

export interface TaskBlock {
  since: string;
  reason: string | null;
  author: ActorRef;
  /** `by` is null with `by_hidden` when the cause lives in a space this key cannot read. */
  by: { id: string; key: string; title: string; state: 'open' | 'canceled' | 'archived' } | null;
  by_hidden: boolean;
}

export interface TaskRef {
  id: string;
  key: string;
  title: string;
  category: StatusCategory;
}

export interface Task {
  id: string;
  key: string;
  /** Keys it had before, here or in another tool. They still open it. */
  former_keys: string[];
  title: string;
  project_id: string;
  project_key: string;
  parent: TaskRef | null;
  external_parent_key: string | null;
  status_id: string;
  status: string;
  category: StatusCategory;
  position: string;
  sub_position: string | null;
  due_date: string | null;
  for_launch: boolean;
  assignee: ActorRef | null;
  labels: Label[];
  note: ResumeNote | null;
  block: TaskBlock | null;
  unblocked: { at: string; by_key: string | null } | null;
  subtasks: { total: number; done: number; canceled: number };
  comments: number;
  attachments: number;
  document_id: string;
  has_description: boolean;
  evidence: string | null;
  origin: string;
  external_url: string | null;
  started_at: string | null;
  closed_at: string | null;
  closed_by: ActorRef | null;
  created_by: ActorRef;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
  version: number;
}

export interface BoardDocument {
  id: string;
  body: string;
  version: number;
  dialect: number;
  locked: boolean;
  updated_by: ActorRef;
  updated_at: string;
  merged?: boolean;
}

export interface DocumentVersion {
  id: string;
  number: number | null;
  state: 'saved' | 'conflict';
  author: ActorRef;
  created_at: string;
  body?: string;
}

export interface Page {
  id: string;
  project_id: string;
  document_id: string;
  title: string;
  position: string;
  is_home: boolean;
  locked: boolean;
  version: number;
  updated_at: string;
  archived_at: string | null;
}

export interface Comment {
  id: string;
  target_type: CommentTarget;
  target_id: string;
  body: string;
  author: ActorRef;
  created_at: string;
  edited_at: string | null;
  archived_at: string | null;
}

export interface Attachment {
  id: string;
  space_id: string;
  sha256: string;
  kind: AttachmentKind;
  mime: string;
  size: number;
  name: string;
  alt: string;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  cover_attachment_id: string | null;
  has_scripts: boolean;
  author: ActorRef;
  created_at: string;
}

export interface Repo {
  id: string;
  project_id: string;
  machine: string;
  path: string;
  remote: string | null;
  created_at: string;
}

export interface BoardEvent {
  id: string;
  seq: number;
  at: string;
  actor: ActorRef;
  entity_type: string;
  entity_id: string;
  project_id: string | null;
  /** The task it is about: its own, or the one a comment or a text belongs to. */
  task_id: string | null;
  op: string;
  /** Field name to `[before, after]`. */
  changes: Record<string, [unknown, unknown]>;
  cause: { type: string; id?: string | undefined; key?: string | null | undefined } | null;
}

export interface LaunchItem extends Task {
  children: Task[];
}

export interface LaunchView {
  project_id: string;
  open: number;
  done: number;
  canceled: number;
  items: LaunchItem[];
}

export type HealthFlag = 'moving' | 'quiet' | 'stale_note' | 'blocked' | 'overdue' | 'no_data';

export interface ProjectOverview {
  project: Project;
  left: LeftState;
  /** Set when the newest note belongs to a task and not to the project. */
  left_task: TaskRef | null;
  health: HealthFlag[];
  half_done: Task[];
  counts: { open: number; doing: number; blocked: number; overdue: number };
  launch: { open: number; total: number };
  last_activity_at: string | null;
  last_commit_at: string | null;
  /** Without the main one, which is the project itself. */
  pages: { id: string; title: string }[];
}

export interface TaskDetail {
  task: Task;
  space: string;
  left: LeftState;
  description: BoardDocument;
  subtasks: Task[];
  comments: Comment[];
  attachments: Attachment[];
  repos: Repo[];
  commits: CommitSignal[];
}

/** A search that found nothing, kept two weeks on the computer of the board. */
export interface SearchMiss {
  text: string;
  /** `bb` is the command, whatever its name is today: the board keeps this word. */
  from: 'app' | 'bb';
  at: string;
}

export interface SearchHit {
  /** `jira` is a task read from Jira: its id is its key. */
  type: 'project' | 'task' | 'page' | 'comment' | 'attachment' | 'jira';
  id: string;
  project_key: string | null;
  task_key: string | null;
  title: string;
  excerpt: string;
  /** Nothing had every word: it has some of them. */
  some?: true;
  /** Found by what it means, without the words. */
  meaning?: true;
}

/** The search by meaning: an optional component with a local model. Without it, the search goes by words. */
export interface MeaningState {
  /** `off`: not installed. `indexing`: making the vectors of the board. `failed`: the model did not load or answer. */
  state: 'off' | 'indexing' | 'ready' | 'failed';
  model: string | null;
  /** Where the model runs, as `cuda: NVIDIA …` or `cpu`. Null until it was loaded once. */
  device: string | null;
  /** Texts with their vector, of all of them. Only the owner sees them: they count closed folders too. */
  done?: number;
  total?: number;
  error?: string;
}

/** A task that means about the same as a new one. */
export interface SimilarTask {
  key: string;
  project_key: string;
  title: string;
  category: StatusCategory;
  /** From 0 to 1. */
  score: number;
}

/** A task that Jira finds by its words: maybe not one of the board. Only read. */
export interface JiraFound {
  key: string;
  title: string;
  url: string;
  /** The name Jira gives to its state. */
  status: string;
  category: 'todo' | 'doing' | 'done';
  type: { kind: JiraKind; name: string };
}

export interface TokenInfo {
  id: string;
  kind: 'device' | 'agent' | 'integration';
  name: string;
  hint: string;
  actor: ActorRef;
  created_at: string;
  expires_at: string | null;
  revoked_at: string | null;
  last_used_at: string | null;
}

export interface CollectorState {
  machine: string;
  at: string;
  repos: number;
  late: boolean;
}

export interface Fingerprint {
  instance_id: string;
  schema_version: number;
  tables: Record<string, { rows: number; sha256: string }>;
  blobs: { count: number; bytes: number; sha256: string };
}

export interface BackupResult {
  file: string;
  bytes: number;
  blobs_total: number;
  blobs_new: number;
  /** What all the copies take in the destination. */
  total_bytes: number;
  removed: number;
}

export interface BackupState {
  /** One copy every day. A board with a passphrase is on until somebody turns it off. */
  on: boolean;
  /** There is a place for them. A restored board has none until somebody chooses it. */
  configured: boolean;
  passphrase: boolean;
  /** The owner said the passphrase is also saved outside of their devices. */
  kept: boolean;
  hour: number;
  /** One copy of each of these weeks stays, besides one of each of the last seven days. */
  weeks: BackupWeeks;
  /** What a whole copy of the board takes. */
  size: number;
  last_ok_at: string | null;
  last_try_at: string | null;
  error: string | null;
  bytes: number;
  max_bytes: number;
  /** When each stored copy was made. */
  copies: string[];
  /** The copy being made right now. */
  running: { done: number; total: number } | null;
  /** Where the copies go, and the other places used before. */
  places: BackupPlace[];
}

export type BackupWeeks = 2 | 6 | 26;

/** Another disk of the machine of the board, and the folder the copies would use there. */
export interface BackupDisk {
  address: string;
  name: string;
  free: number;
}

/** The file with everything, on its way to whoever asked for it. */
export interface SingleState {
  done: number;
  total: number;
  state: 'waiting' | 'sending' | 'done' | 'failed';
}

export interface BackupPlace {
  address: string;
  name: string;
  on: boolean;
}

export interface StorageState {
  count: number;
  bytes: number;
  warning: boolean;
  unused: number;
  projects: { id: string; bytes: number }[];
  heavy: { id: string; name: string; size: number; project_id: string | null }[];
  /** What is left in the disk of the server. */
  free: number;
  machine: string;
}

/** A task read from Jira. It lives there: here it is only seen. */
export interface JiraItem {
  key: string;
  title: string;
  url: string;
  /** The name Jira gives to its state. */
  status: string;
  category: 'todo' | 'doing' | 'done';
  due_date: string | null;
  updated_at: string;
  /** Only for subtasks. The parent may belong to someone else: then it comes too, as not his. */
  parent_key: string | null;
  /** The sprint in progress it belongs to. */
  sprint: string | null;
  /** The id of its state, which the columns of the board list. */
  status_id: string;
  /** Its column on the board of its sprint, from 0. Null when the board is not known or does not show its state. */
  column: number | null;
  /** The kind of task, with the name the site gives it. */
  type: { kind: JiraKind; name: string };
  /** Who has it, as Jira names the person. Null when nobody has it. */
  assignee: string | null;
  /**
   * Assigned to the owner of the key. The others only come as the parent of one of his subtasks, or as a subtask
   * of one of his tasks: they are seen, and never counted or moved as his.
   */
  mine: boolean;
  /** When it reached the column it is in: its last change of state from another column, or when it was created. */
  since: string;
  /** What the development panel of Jira says. Null when nothing of code is connected to it. */
  code: JiraCode | null;
}

export type JiraKind = 'task' | 'bug' | 'story' | 'epic' | 'sub';

/** A pull request, or only a branch. The number and the address are null when Jira does not give them. */
export interface JiraCode {
  pr: { number: number | null; state: 'open' | 'merged' | 'declined'; url: string | null } | null;
  branch: boolean;
}

export interface JiraSprint {
  id: string;
  name: string;
  ends_at: string | null;
}

export interface JiraState {
  project_id: string;
  site: string;
  connected_at: string;
  /** The day its key expires, as the owner wrote it: Jira does not tell. */
  expires_on: string | null;
  read_at: string;
  /** Why the last read failed. `key` waits for another key; `down` tries again by itself. */
  error: 'key' | 'down' | null;
  sprints: JiraSprint[];
  items: JiraItem[];
  /** The owner lets the app move its tasks of Jira. Off when connected, after an undo and when this home closes. */
  writes: boolean;
  /** The last move said this key can read and cannot write. False again with another key or after a move. */
  read_only?: boolean;
  /** The order of the columns the owner saved, used when the key cannot read the board. Null: by the kind of state. */
  order?: string[] | null;
  /** For each sprint, the states in each column of its board, in order. Absent when the key cannot read the board. */
  columns?: Record<string, string[][]>;
  /** For each sprint, the names of the columns of its board, in the same order. */
  column_names?: Record<string, string[]>;
}

/** A piece of text written in Jira, reduced to what the screens know how to draw. Never HTML. */
export type JiraInline =
  | { type: 'text'; text: string; bold?: true; italic?: true; code?: true; link?: string }
  | { type: 'mention'; text: string }
  | { type: 'emoji'; text: string }
  | { type: 'break' };

export type JiraBlock =
  | { type: 'paragraph'; content: JiraInline[] }
  | { type: 'heading'; level: number; content: JiraInline[] }
  | { type: 'list'; ordered: boolean; items: JiraBlock[][] }
  | { type: 'quote'; content: JiraBlock[] }
  | { type: 'code'; text: string }
  | { type: 'table'; rows: JiraBlock[][][] }
  | { type: 'rule' }
  /** A picture inside the text. `attachment` is null when no file of the task has its name, alone. */
  | { type: 'image'; name: string; attachment: string | null }
  /** Something the screens do not draw: it is seen in Jira. */
  | { type: 'unknown' };

/** Where a task can go now, as Jira says it. The name is the one of the state it reaches. */
export interface JiraTarget {
  transition: string;
  status: string;
  name: string;
  category: 'todo' | 'doing' | 'done';
  /** It asks for data or has a screen of its own: it is moved in Jira. */
  in_jira: boolean;
}

export interface JiraFile {
  id: string;
  name: string;
  mime: string;
  size: number;
  created_at: string | null;
  author: string;
  /** Shown as a picture. Everything else is saved. */
  image: boolean;
}

export interface JiraComment {
  id: string;
  author: string;
  created_at: string | null;
  updated_at: string | null;
  body: JiraBlock[];
}

/** The newest first. `next` asks for the ones before, null when there are no more. */
export interface JiraComments {
  comments: JiraComment[];
  total: number;
  next: number | null;
}

/** A task of Jira as it is right now. Read when it is opened and never kept. */
export interface JiraIssueView {
  key: string;
  url: string;
  title: string;
  status: { id: string; name: string; category: 'todo' | 'doing' | 'done' };
  parent_key: string | null;
  /** In the order of the columns of its board, when it is known; then in the order Jira gives. */
  targets: JiraTarget[];
  description: JiraBlock[] | null;
  files: JiraFile[];
  comments: JiraComments;
  read_at: string;
}

/** How a move ended. The task as it is now, or null when Jira did not answer the reading after moving. */
export interface JiraMove {
  issue: JiraIssueView | null;
}

/** A file of a Jira task behind an address that works for a few minutes. */
export interface JiraFileLink {
  id: string;
  mode: 'view' | 'thumb' | 'save';
  path: string;
  expires_at: string;
}

/** What a copy says before it is restored. */
export interface CopyInfo {
  created_at: string;
  projects: number;
  /** The computer it was saved in. Copies from before the move between computers do not say it. */
  home?: string | null;
  /** What is left on the disk of this board, when the copy is only checked. Null when nobody knows. */
  free?: number | null;
}

export interface BackupVerification {
  copy: string;
  ok: boolean;
  /** True when the passphrase was given and every file was opened and checked. */
  opened: boolean;
  blobs: number;
  missing: string[];
  damaged: string[];
}

/** Where the board stands on this computer. Only `open` takes changes. */
export type HomeState = 'open' | 'arriving' | 'moving' | 'closed' | 'conflict';

/** One change of the history: its number and its name. Two homes with the same pair hold the same past up to there. */
export interface HistoryPoint {
  seq: number;
  event_id: string | null;
}

/** Where a closed home went. `url` is null while the new one is seen only on its own computer, and while the board is still moving there. */
export interface MovedTo {
  home_id: string | null;
  term: number;
  name: string;
  url: string | null;
}

/** What every answer about the home carries: `/me`, the live events and a refused change. */
export interface HomeBlock {
  home_id: string;
  name: string;
  term: number;
  state: HomeState;
  url: string | null;
  moved_to: MovedTo | null;
}

export interface HomePeer {
  home_id: string;
  name: string;
  url: string | null;
  term: number;
  state: HomeState | 'unknown';
  /** When it last answered. */
  seen_at: string | null;
  /** The last change both have alike. */
  common: HistoryPoint | null;
}

/**
 * Why the other home could not be closed from here. `unreachable`: it does not answer. `stale`: the file is older than
 * another move. `no_link`: the copy came without its secrets. `diverged`: both changed apart.
 */
export type HomeProblem = 'unreachable' | 'stale' | 'no_link' | 'diverged';

/**
 * Why this home has no address yet, in `details.reason` of `home_address`. The first four come from Tailscale; `address_missing`
 * is a search that did not find the entry yet, which the app keeps asking while the agent works.
 */
export type AddressReason =
  | 'tailscale_missing'
  | 'tailscale_off'
  | 'tailscale_denied'
  | 'tailscale_https_off'
  | 'address_missing'
  | 'address_public'
  | 'address_other_machine'
  | 'address_unreachable';

export interface AddressProblem {
  reason: AddressReason;
  /** Where to turn HTTPS on, with `tailscale_https_off`. */
  link?: string;
}

export interface HomeInfo extends HomeBlock {
  peer: HomePeer | null;
  /** Still looking for the other home, to close it. */
  searching: boolean;
  problem: HomeProblem | null;
  /** True when this home answered at its own address the last time it tried. */
  visible: boolean;
  /** What the other home had and came here when it closed, with nothing to choose. */
  brought: HomeBrought | null;
  /** When this home opened after another one had the board; null when it never moved. */
  since: string | null;
  /** The keys that proved themselves here since then: the devices and agents that followed. */
  arrived: string[];
}

/** The changes made in the other home after the move that came here when it closed. `commits`: how many of them were commits. */
export interface HomeBrought {
  name: string;
  total: number;
  commits: number;
  at: string;
}

/** After choosing between two homes that changed apart: which board goes on, and where the other one stays in a file. */
export interface HomeChoice {
  home: HomeInfo;
  /** The computer that keeps the file, and its name there. */
  where: string;
  file: string;
}

/** What taking the board did with the other home. */
export interface TakeOver {
  home: HomeInfo;
  /** `done`: the other one gave what it had and closed. `quiet`: it does not answer, and it will be closed when it does. */
  result: 'done' | 'quiet' | 'stale' | 'diverged' | 'no_link';
  /** Changes made there after the file, that came here. */
  brought: number;
  /** With `stale`: where the board lives now, as far as the other home knows. */
  there?: MovedTo | null;
}

/** A home proves it holds the board to a device, with the key that device already has. */
export interface HomeProof {
  instance_id: string;
  home_id: string;
  term: number;
  state: HomeState;
  url: string | null;
  mac: string;
}

/** Who made a change, as the other home needs to know: a commit noted by the collector counts apart, whatever key it used. */
export type ChangeWho = ActorKind | 'collector';

export interface HomeChange {
  seq: number;
  at: string;
  who: ChangeWho;
  actor: ActorRef;
  entity_type: string;
  op: string;
  project_id: string | null;
  task_id: string | null;
  /** The key of the project and of the task, and the title of the task (or the name of the project), as they are in that home. */
  project: string | null;
  task: string | null;
  title: string | null;
  /** Can be sent to the other home again and give the same result: today, only commits. */
  repeatable: boolean;
}

/** The changes of one home after the last one both have alike. */
export interface HomeChanges {
  total: number;
  repeatable: number;
  by: Record<ChangeWho, number>;
  /** Up to 50, the newest first. */
  items: HomeChange[];
  more: boolean;
  /** The repeatable ones, in the body the collector sends. */
  commits: { repo_id: string; commits: CommitSignalInput[] }[];
}

/** One home, as `GET /home/changes` shows it: who it is and what it changed after the last change both have alike. */
export type HomeSide = Pick<HomeBlock, 'home_id' | 'name' | 'term' | 'state'> & Omit<HomeChanges, 'commits'>;

/** What changed in each home after the last change both have alike. `there` is `null` when the other one does not answer. */
export interface HomeCompare {
  common: HistoryPoint | null;
  here: HomeSide;
  there: HomeSide | null;
  there_error: 'unreachable' | 'no_peer' | null;
}

export interface CommitSignalInput {
  sha: string;
  title: string;
  at: string;
  keys?: string[];
}

/** The tasks of the spaces outside work, by date: overdue, today, this week, later, without date and done. */
export interface LifeList {
  /** The day of the board when it was read, `YYYY-MM-DD`. */
  today: string;
  spaces: Pick<Space, 'id' | 'slug' | 'name'>[];
  /** The six groups, always in this order, also when empty. Done only has the last 30 days. */
  groups: { group: DueGroup; tasks: Task[] }[];
}

export interface LifeReminder {
  kind: ReminderKind;
  /** When it is due to show, as an ISO moment. */
  at: string;
  /** «mañana», «hoy»: when the task falls due, said from the day of the reminder. */
  when: string;
  task: Task;
}
