import { z } from 'zod';
import { ORIGINS, PROJECT_KEY, TASK_KEY, type Origin } from './ids.ts';

/** Request bodies of `/api/v1`. Unknown fields are rejected, so a typo never passes in silence. */
const id = z.uuid();
const ref = z.string().min(1).max(64);
const text = z.string().max(250_000);
const note = z.string().max(2000).optional();
const status = z.string().min(1).max(64);
const day = z.iso.date();
const openSubtasks = z.enum(['done', 'cancel']).optional();

const bytes = z.int().min(1_000_000);
const passphrase = z.string().min(12).max(500);
const jiraKey = z.string().max(50).regex(/^[A-Z][A-Z0-9_]*-[1-9]\d*$/);
const jiraToken = z.string().trim().regex(/^[\x21-\x7e]{10,2000}$/);

const origin = z.enum(Object.keys(ORIGINS) as Origin[]).optional();

const homeUrl = z.url({ protocol: /^https?$/ }).max(300);
const point = z.strictObject({ seq: z.int().min(0), event_id: z.string().max(64).nullable() });
const homeState = z.enum(['open', 'arriving', 'moving', 'closed', 'conflict']);
const homeId = z.string().min(1).max(64);
const hex64 = z.string().regex(/^[0-9a-f]{64}$/);
/** What one home tells the other about itself. */
const homeSelf = { home_id: homeId, name: z.string().min(1).max(100), url: homeUrl.nullable(), term: z.int().min(1) };
const place = { before: ref.optional(), after: ref.optional() };

export const schemas = {
  /** `tb` says who it is: its key can never move a task of Jira. */
  pair: z.strictObject({ code: z.string().min(1).max(64), device_name: z.string().min(1).max(100), program: z.literal('tb').optional() }),
  createToken: z.strictObject({
    kind: z.enum(['agent', 'integration']),
    name: z.string().min(1).max(100),
    expires_at: z.iso.datetime().nullish(),
  }),

  /** Bytes. Other files follow the limit of the videos. */
  setLimits: z.strictObject({ video: bytes, image: bytes, html: bytes, storageWarning: bytes }).partial(),

  /** The slug comes from the name when it is not given. */
  createSpace: z.strictObject({ id: id.optional(), name: z.string(), slug: z.string().regex(/^[a-z][a-z0-9-]{0,30}$/).optional(), agents_can_read: z.boolean().optional(), outside_work: z.boolean().optional() }),
  patchSpace: z.strictObject({
    name: z.string().optional(),
    agents_can_read: z.boolean().optional(),
    export_enabled: z.boolean().optional(),
    push_details: z.boolean().optional(),
    find_icons: z.boolean().optional(),
    outside_work: z.boolean().optional(),
    ...place,
  }),

  createProject: z.strictObject({
    id: id.optional(),
    /** It comes from the name when it is not given. */
    key: z.string().regex(PROJECT_KEY).optional(),
    name: z.string(),
    /** Without it, the server chooses: see `defaultSpace`. */
    space: ref.optional(),
    summary: z.string().optional(),
    audience: z.string().optional(),
    goal: z.string().optional(),
    status: z.enum(['active', 'live', 'paused']).optional(),
    origin,
    is_inbox: z.boolean().optional(),
    page: text.optional(),
    note,
  }),
  patchProject: z.strictObject({
    key: z.string().regex(PROJECT_KEY).optional(),
    origin,
    is_inbox: z.boolean().optional(),
    name: z.string().optional(),
    space: ref.optional(),
    summary: z.string().optional(),
    audience: z.string().optional(),
    goal: z.string().optional(),
    status: z.enum(['active', 'live', 'paused']).optional(),
    note,
    ...place,
  }),
  icon: z.strictObject({ attachment_id: id.nullish(), emoji: z.string().max(40).nullish(), initials: z.literal(true).optional() }),
  /** Best first. One alone is shown; of several, the owner picks. */
  autoIcon: z.strictObject({ attachment_ids: z.array(id).max(3) }),
  linkRepo: z.strictObject({ machine: z.string().min(1).max(100), path: z.string().min(1).max(1000), remote: z.string().max(500).nullish() }),

  createPage: z.strictObject({ id: id.optional(), title: z.string(), body: text.optional(), note }),
  patchPage: z.strictObject({ title: z.string().optional(), locked: z.boolean().optional(), is_home: z.literal(true).optional(), ...place }),

  saveDocument: z.strictObject({ base_version: z.int().min(0), body: text, session: z.string().max(64).optional() }),
  documentOp: z.intersection(
    z.discriminatedUnion('op', [
      z.object({ op: z.literal('replace'), find: text, replace: text }),
      z.object({ op: z.literal('replace_section'), heading: z.string().min(1).max(300), text }),
      z.object({ op: z.literal('append'), text, heading: z.string().min(1).max(300).optional() }),
    ]),
    z.object({ note }),
  ),
  restoreVersion: z.strictObject({ version_id: id }),

  createTask: z.strictObject({
    id: id.optional(),
    project: ref.optional(),
    parent: ref.optional(),
    title: z.string(),
    description: text.optional(),
    status: status.optional(),
    due_date: day.nullish(),
    /** The date in words («el viernes», «antes del 15»), read on the day of the server. Not with `due_date`. */
    due_text: z.string().max(200).optional(),
    /** Reads the date from the title and takes the phrase out of it. */
    date_in_title: z.boolean().optional(),
    for_launch: z.boolean().optional(),
    labels: z.array(z.string()).max(20).optional(),
    /** Keys it had in another tool. */
    former_keys: z.array(z.string().regex(TASK_KEY)).max(10).optional(),
    /** On top of its column. Without it, several tasks made in a row keep their order. */
    first: z.boolean().optional(),
    note,
  }),
  patchTask: z.strictObject({
    title: z.string().optional(),
    due_date: day.nullish(),
    due_text: z.string().max(200).optional(),
    for_launch: z.boolean().optional(),
    assignee_id: id.nullish(),
    evidence: z.string().nullish(),
    labels: z.array(z.string()).max(20).optional(),
    note,
  }),
  startTask: z.strictObject({ note }),
  moveTask: z.strictObject({ status, ...place, open_subtasks: openSubtasks, evidence: z.string().optional(), note }),
  closeTask: z.strictObject({ evidence: z.string().optional(), open_subtasks: openSubtasks, note }),
  blockTask: z.strictObject({ reason: z.string().optional(), by: ref.optional(), note }),
  noteOnly: z.strictObject({ note }),
  setNote: z.strictObject({ text: z.string().max(2000).nullable() }),
  convertTask: z.strictObject({ parent: ref.nullable(), note }),
  moveToProject: z.strictObject({ project: ref, note }),
  /** All of them or none. Each names its project, so one request also brings them back. */
  moveTasks: z.strictObject({ items: z.array(z.strictObject({ task: ref, project: ref })).min(1).max(500) }),
  orderSubtask: z.strictObject(place),

  createLabel: z.strictObject({ name: z.string(), icon: z.string().max(30).nullish(), color: z.string().max(30).nullish() }),
  patchLabel: z.strictObject({ name: z.string().optional(), icon: z.string().max(30).nullish(), color: z.string().max(30).nullish() }),

  createComment: z.strictObject({ id: id.optional(), target_type: z.enum(['task', 'project', 'page']), target: ref, body: text, note }),
  patchComment: z.strictObject({ body: text }),

  patchAttachment: z.strictObject({
    alt: z.string().optional(),
    width: z.int().positive().nullish(),
    height: z.int().positive().nullish(),
    duration_ms: z.int().positive().nullish(),
    cover_attachment_id: id.nullish(),
  }),
  signLinks: z.strictObject({
    items: z.array(z.strictObject({ id, mode: z.enum(['rest', 'run']).optional(), theme: z.enum(['light', 'dark']).optional() })).min(1).max(200),
  }),

  commits: z.strictObject({
    repo_id: id,
    commits: z
      .array(z.strictObject({ sha: z.string().regex(/^[0-9a-f]{7,64}$/), title: z.string().max(1000), keys: z.array(z.string().max(30)).max(50).optional(), at: z.iso.datetime({ offset: true }) }))
      .max(500),
  }),
  searchMiss: z.strictObject({ text: z.string().min(1).max(200), from: z.enum(['app', 'bb']) }),
  heartbeat: z.strictObject({ machine: z.string().min(1).max(100), repos: z.int().min(0) }),
  readMark: z.strictObject({ entity_type: z.enum(['board', 'project', 'task', 'page']), entity_id: z.string().max(64).optional(), seq: z.int().min(0) }),

  setPassphrase: z.strictObject({ passphrase, current: passphrase.optional() }),
  checkPassphrase: z.strictObject({ passphrase: z.string().min(1).max(500) }),
  patchBackups: z.strictObject({ on: z.boolean(), hour: z.number().int().min(0).max(23), weeks: z.literal([2, 6, 26]), max_gb: z.number().positive().max(1e6), kept: z.boolean() }).partial(),
  setBackupPlace: z.strictObject({ address: z.string().trim().min(1).max(1000) }),
  withPassphrase: z.strictObject({ passphrase: passphrase.optional() }),

  connectJira: z.strictObject({ site: z.string().trim().min(1).max(300), email: z.string().trim().regex(/^[^\s:@]+@[^\s:@]+$/).max(300), token: jiraToken, expires_on: day.nullish() }),
  setJiraToken: z.strictObject({ token: jiraToken, expires_on: day.nullish() }),
  setJiraWrites: z.strictObject({ on: z.boolean() }),
  /** Column names in order; null goes back to the kind of each state. */
  setJiraOrder: z.strictObject({ order: z.array(z.string().trim().min(1).max(80)).max(30).nullable() }),
  /** The state the screen showed, and where it goes. */
  moveJira: z.strictObject({ transition: z.string().regex(/^\d{1,10}$/), from: z.string().regex(/^\d{1,18}$/), to: z.string().regex(/^\d{1,18}$/), undo: z.boolean().optional() }),
  jiraFileLinks: z.strictObject({
    key: jiraKey,
    items: z.array(z.strictObject({ id: z.string().regex(/^[1-9]\d{0,17}$/), mode: z.enum(['view', 'thumb', 'save']) })).min(1).max(100),
  }),

  takeOver: z.strictObject({ alone: z.boolean().optional(), wait: z.boolean().optional() }),
  homeSearch: z.strictObject({ on: z.boolean() }),
  homeChoose: z.strictObject({ keep: z.enum(['here', 'there']), passphrase: z.string().min(1).max(500) }),
  homeAddress: z.strictObject({ url: homeUrl.optional(), serve: z.boolean().optional() }),
  homeClose: z.strictObject({ url: homeUrl.nullish() }),
  homeSeen: z.strictObject({ url: homeUrl, term: z.int().min(1).optional() }),
  homeProof: z.strictObject({ who: hex64, nonce: hex64 }),
  homeEcho: z.strictObject({ nonce: hex64 }),
  peerHello: z.strictObject({ ...homeSelf, state: homeState, tip: point.nullable(), taking_from: homeId.nullable() }),
  peerFreeze: z.strictObject(homeSelf),
  peerDone: z.strictObject(homeSelf),
  peerAside: z.strictObject({ ...homeSelf, passphrase: z.string().min(1).max(500) }),
} as const;

export type Input<K extends keyof typeof schemas> = z.infer<(typeof schemas)[K]>;
