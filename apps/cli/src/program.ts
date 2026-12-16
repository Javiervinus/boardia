import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, openAsBlob, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { APP_VERSION, BRAND, canonicalMarkdown, dayOf, longDay, whenText, ProofError, PROJECT_KEY, t, TASK_KEY, type ApiClient, type Attachment, type BackupState, type BackupWeeks, type BoardDocument, type CommentTarget, type HomeProblem, type TakeOver, type DueHint, type Input, type MessageKey, type Task, type TokenInfo } from '@task-board/core';
import { Command, Option } from 'commander';
import { collect, refreshIcons } from './collect.ts';
import * as show from './render.ts';
import { remoteOf, Session, UsageError, type GlobalOptions } from './session.ts';

const cmd = BRAND.command;
type Options = Record<string, string | boolean | string[] | undefined>;
type Run = (session: Session, args: string[], options: Options) => Promise<{ data: unknown; text: string }>;

const str = (value: Options[string]): string | undefined => (typeof value === 'string' ? value : undefined);
const answer = (data: unknown, text: string) => ({ data, text });
const onOff = (option: string, value: string | undefined): boolean | undefined => {
  if (value === undefined) return undefined;
  if (value !== 'on' && value !== 'off') throw new UsageError(t('cli.error.choice', { option, value }));
  return value === 'on';
};

/** A number above zero, as bytes. */
const amount = (option: string, value: string | undefined, unit: number): number | undefined => {
  if (value === undefined) return undefined;
  const number = Number(value.replace(',', '.'));
  if (!(number > 0)) throw new UsageError(t('cli.error.choice', { option, value }));
  return Math.round(number * unit);
};

function read(file: string): string {
  try {
    return readFileSync(file === '-' ? 0 : file, 'utf8');
  } catch {
    throw new UsageError(t('cli.error.file', { file }));
  }
}
const input = (value: string): string => (value === '-' ? read('-') : value);
/** A passphrase comes in a file, never as an argument that other programs of the machine can see. */
const secret = (file: string | undefined): string | undefined => (file === undefined ? undefined : read(file).trim());

/** Markdown from the command. `--dry-run` checks it here, because nothing reaches the server. */
function markdown(session: Session, value: string | undefined): string | undefined {
  const text = value === undefined ? undefined : input(value);
  if (text && session.options.dryRun) canonicalMarkdown(text);
  return text;
}

async function upload({ api }: Session, file: string, space: string, alt: string | undefined, use?: 'logo'): Promise<Attachment> {
  const content = await openAsBlob(file).catch(() => {
    throw new UsageError(t('cli.error.file', { file }));
  });
  return api.upload(content, { space, name: basename(file), ...(alt && { alt }), ...(use && { use }) });
}

const fileLine = (file: Attachment): string => {
  const text = (file.alt || file.name).replace(/[\\[\]*_`<>]/g, '\\$&');
  return `${file.kind === 'file' ? '' : '!'}[${text}](attachment:${file.id})`;
};

interface Target {
  type: CommentTarget;
  id: string;
  label: string;
  space: string;
  title: string;
  document: string;
}

/** `FARO-12` is a task, `FARO` a project with its main page, `FARO/Notas` another page. */
async function target(api: ApiClient, ref: string): Promise<Target> {
  const key = ref.toUpperCase();
  if (TASK_KEY.test(key)) {
    const { task } = await api.task(key);
    return { type: 'task', id: task.id, label: task.key, space: (await api.project(task.project_id)).project.space_id, title: `${task.key} ${task.title}`, document: task.document_id };
  }
  const [projectKey = '', ...rest] = ref.split('/');
  if (!PROJECT_KEY.test(projectKey.toUpperCase())) throw new UsageError(t('cli.error.reference', { ref }));
  const { project, pages } = await api.project(projectKey);
  const name = rest.join('/').toLocaleLowerCase();
  const page = pages.find((x) => (name ? x.title.toLocaleLowerCase() === name : x.is_home));
  if (!page) throw new UsageError(t('cli.error.reference', { ref }));
  const common = { space: project.space_id, title: `${project.key}/${page.title}`, document: page.document_id };
  return name ? { ...common, type: 'page', id: page.id, label: common.title } : { ...common, type: 'project', id: project.id, label: project.key };
}

const saved = (document: BoardDocument) => answer(document, t(document.merged ? 'cli.saved.merged' : 'cli.saved', { version: document.version, author: document.updated_by.name }));
const oneTask = (task: Task) => answer(task, show.taskList([{ ...task, parent: null }]));

/** What the server read of a date in words, and the advice for an hour, which is not kept. */
const dueLines = (task: Task & { when?: DueHint }): string[] => {
  if (!task.when) return [];
  const read = task.when.phrase && task.due_date ? t('cli.due.read', { phrase: task.when.phrase, when: whenText(task.due_date, dayOf()) }) : '';
  return [read, task.when.has_time ? t('cli.due.hour') : ''].filter(Boolean);
};
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

export function createProgram(print: (text: string) => void): Command {
  const program = new Command(cmd)
    .description(t('cli.about', { name: BRAND.name }))
    .version(APP_VERSION, '--version', t('opt.version'))
    .option('--json', t('opt.json'))
    .option('--dry-run', t('opt.dry'))
    .option('--profile <name>', t('opt.profile'))
    .helpOption('-h, --help', t('cli.help'))
    .helpCommand(false)
    .showHelpAfterError(false)
    .exitOverride();
  const titles: Record<string, MessageKey> = { 'Usage:': 'cli.usage', 'Arguments:': 'cli.arguments', 'Options:': 'cli.options', 'Global Options:': 'cli.global', 'Commands:': 'cli.commands' };
  program.configureHelp({ styleTitle: (title) => (titles[title] ? t(titles[title]) : title) });

  const group = (name: string) => program.command(name).description(t(`cli.${name}` as MessageKey)).helpCommand(false);

  /** `options` pairs a flag with its text. */
  function add(parent: Command, usage: string, options: Record<string, MessageKey>, run: Run): void {
    const name = usage.split(' ')[0]!;
    const path = parent === program ? name : `${parent.name()}.${name}`;
    const command = parent.command(usage).description(t(`cli.${path}` as MessageKey));
    for (const [flags, text] of Object.entries(options)) command.addOption(new Option(flags, t(text, { cmd })));
    command.action(async () => {
      const globals = command.optsWithGlobals<GlobalOptions & Options>();
      const result = await run(new Session(globals), command.processedArgs as string[], command.opts());
      print(globals.json ? JSON.stringify(result.data, null, 2) : result.text);
    });
  }
  const NOTE = { '--note <text>': 'opt.note' } as const;
  const note = (options: Options) => ({ note: str(options.note) });

  add(program, 'context', { '--project <key>': 'opt.project' }, async (session, _, options) => {
    const { api } = session;
    const detail = await api.project(await session.projectHere(str(options.project)));
    const home = detail.pages.find((page) => page.is_home);
    const [page, tasks] = await Promise.all([home ? api.document(home.document_id) : null, api.tasks({ project: detail.project.id, include_subtasks: true })]);
    return answer({ ...detail, page, tasks }, show.context(detail, page, tasks));
  });
  add(program, 'status', {}, async (session) => {
    const { api } = session;
    const [health, me, { collectors }] = await Promise.all([api.health(), api.me(), api.overview()]);
    const view = { health, me, collectors, backups: me.owner ? await api.backupState() : null };
    return answer(view, show.status(view, session));
  });
  add(program, 'note [text] [key]', { '--clear': 'opt.clear' }, async (session, [text, key], options) => {
    if (!text && !options.clear) throw new UsageError(t('cli.error.option', { cmd, command: 'note' }));
    const value = options.clear ? null : input(text!);
    const given = options.clear ? (text ?? key) : key;
    const at = given?.toUpperCase() ?? (await session.currentTask());
    const isTask = at !== null && !PROJECT_KEY.test(at);
    const result = isTask ? await session.api.noteTask(at, value) : await session.api.noteProject(await session.projectHere(at ?? undefined), value);
    return answer(result, result.note ? t('cli.note.saved', { key: result.key, text: result.note.text }) : t('cli.note.cleared', { key: result.key }));
  });
  add(program, 'search [text]', { '--misses': 'opt.misses' }, async ({ api }, [text], options) => {
    if (options.misses) {
      const misses = await api.searchMisses();
      return answer(misses, misses.map((miss) => `- «${miss.text}» (${miss.from === 'app' ? miss.from : cmd}, ${show.age(miss.at)})`).join('\n') || t('cli.search.misses.none'));
    }
    if (!text?.trim()) throw new UsageError(t('cli.search.empty'));
    // A server before the search by meaning does not know the question: then nothing is said about it.
    const [hits, meaning] = await Promise.all([api.search(text), api.meaning().catch(() => null)]);
    // What found nothing is noted on the board, to know later what the search lacks. It never stops the answer.
    if (!hits.length) await api.addSearchMiss({ text: text.trim().slice(0, 200), from: 'bb' }).catch(() => undefined);
    const lines = hits.map((hit) => `- ${hit.task_key ?? hit.project_key ?? ''} [${hit.type}${hit.meaning ? `, ${t('cli.search.meant')}` : ''}] ${hit.title}${hit.excerpt ? `\n  > ${hit.excerpt.replace(/\s+/g, ' ')}` : ''}`);
    const how = meaning && meaning.state !== 'ready' && t(`cli.search.meaning.${meaning.state}`);
    return answer(hits, [[hits.some((hit) => hit.some) && t(hits.some((hit) => hit.meaning) ? 'cli.search.someMeant' : 'cli.search.some'), ...lines].filter(Boolean).join('\n') || t('show.none'), how].filter(Boolean).join('\n\n'));
  });
  add(program, 'history [key]', {}, async ({ api }, [key]) => {
    const list = await api.history(!key ? {} : TASK_KEY.test(key.toUpperCase()) ? { task: key } : { project: key });
    return answer(list, show.events(list));
  });
  add(program, 'collect', {}, async (session) => {
    const result = await collect(session);
    return answer(result, t('cli.collected', result));
  });
  add(program, 'attach <file>', { '--to <ref>': 'opt.to', '--alt <text>': 'opt.alt', '--under <heading>': 'opt.under', '--no-insert': 'opt.insert.no', ...NOTE }, async (session, [file], options) => {
    const to = str(options.to);
    if (!to) throw new UsageError(t('cli.error.option', { cmd, command: 'attach' }));
    const place = await target(session.api, to);
    const attachment = await upload(session, file!, place.space, str(options.alt));
    const line = fileLine(attachment);
    if (options.insert !== false) await session.api.editDocument(place.document, { op: 'append', text: line, heading: str(options.under), ...note(options) });
    return answer({ attachment, line }, line);
  });

  const task = group('task');
  add(task, 'list', { '--project <keys>': 'opt.projects', '--space <name>': 'opt.space', '--status <status>': 'opt.status', '--subtasks': 'opt.subtasks', '--blocked': 'opt.blocked', '--launch': 'opt.launch', '--archived': 'opt.archived' }, async ({ api }, _, options) => {
    const flag = (name: string) => (options[name] ? true : undefined);
    // Without a space or a project, only the work: Vida is listed with --space or with «life list».
    const tasks = await api.tasks({ project: str(options.project), space: str(options.space), status: str(options.status), include_subtasks: flag('subtasks'), blocked: flag('blocked'), launch: flag('launch'), archived: flag('archived'), work: true } as Parameters<ApiClient['tasks']>[0]);
    return answer(tasks, show.taskList(tasks));
  });
  add(task, 'show <key>', {}, async ({ api, machine }, [key]) => {
    const detail = await api.task(key!, { machine });
    return answer(detail, show.taskDetail(detail));
  });
  const FIELDS = { '--due <date>': 'opt.due', '--launch': 'opt.launch', '--label <names...>': 'opt.label' } as const;
  const fields = (options: Options) => ({
    ...(typeof options.due === 'string' && (options.due === 'none' ? { due_date: null } : ISO_DAY.test(options.due) ? { due_date: options.due } : { due_text: options.due })),
    ...(options.launch !== undefined && { for_launch: Boolean(options.launch) }),
    ...(options.label !== undefined && { labels: options.label as string[] }),
    ...note(options),
  });
  add(task, 'add <title>', { '--project <key>': 'opt.project', '--parent <key>': 'opt.parent', '--description <markdown>': 'opt.description', '--status <status>': 'opt.status', ...FIELDS, ...NOTE }, async (session, [title], options) => {
    const parent = str(options.parent);
    const where = parent ? { parent } : { project: await session.projectHere(str(options.project)).catch(async (error: unknown) => (await session.api.projects()).find((p) => p.is_inbox)?.id ?? Promise.reject(error)) };
    const created = await session.api.createTask({ title: title!, ...where, description: markdown(session, str(options.description)), status: str(options.status), ...fields(options) });
    // With the search by meaning, the ones that look the same: a copy is better closed now than found later.
    const similar = created.similar?.length ? [t('cli.task.similar'), ...created.similar.map((x) => `- ${x.key} ${x.title} (${t(`status.${x.category === 'backlog' ? 'todo' : x.category}`)})`)] : [];
    return answer(created, [show.taskList([{ ...created, parent: null }]), ...dueLines(created), ...similar].join('\n'));
  });
  add(task, 'edit <key>', { '--title <text>': 'opt.title', '--evidence <text>': 'opt.evidence', ...FIELDS, '--no-launch': 'opt.launch.no', ...NOTE }, async ({ api }, [key], options) =>
  {
    const changed = await api.patchTask(key!, { title: str(options.title), evidence: str(options.evidence), ...fields(options) });
    return answer(changed, [show.taskList([{ ...changed, parent: null }]), ...dueLines(changed)].join('\n'));
  });
  add(task, 'start <key>', NOTE, async (session, [key], options) => {
    const started = await session.api.startTask(key!, note(options));
    await session.rememberTask(started.id);
    return oneTask(started);
  });
  const CLOSE = { '--evidence <text>': 'opt.evidence', '--subtasks <what>': 'opt.subs', ...NOTE } as const;
  const closing = (options: Options): Input<'closeTask'> => ({ evidence: str(options.evidence), open_subtasks: str(options.subtasks) as 'done' | undefined, ...note(options) });
  add(task, 'move <key> <status>', CLOSE, async (session, [key, status], options) => {
    const moved = await session.api.moveTask(key!, { status: status!, ...closing(options) });
    if (moved.closed_at) await session.forgetTask(moved.id);
    return oneTask(moved);
  });
  for (const [name, act] of [['done', 'doneTask'], ['cancel', 'cancelTask']] as const) {
    add(task, `${name} <key>`, CLOSE, async (session, [key], options) => {
      const closed = await session.api[act](key!, closing(options));
      await session.forgetTask(closed.id);
      return oneTask(closed);
    });
  }
  add(task, 'block <key>', { '--reason <text>': 'opt.reason', '--by <key>': 'opt.by', ...NOTE }, async ({ api }, [key], options) => oneTask(await api.blockTask(key!, { reason: str(options.reason), by: str(options.by), ...note(options) })));
  add(task, 'unblock <key>', NOTE, async ({ api }, [key], options) => oneTask(await api.unblockTask(key!, note(options))));
  add(task, 'convert <key>', { '--parent <key>': 'opt.parent', ...NOTE }, async ({ api }, [key], options) => oneTask(await api.convertTask(key!, { parent: str(options.parent) ?? null, ...note(options) })));
  add(task, 'transfer <keys> <project>', NOTE, async ({ api }, [keys, project], options) => {
    const list = keys!.split(',').map((key) => key.trim()).filter(Boolean);
    if (list.length < 2) return oneTask(await api.moveToProject(keys!, { project: project!, ...note(options) }));
    if (options.note) throw new UsageError(t('cli.error.note_several'));
    const moved = await api.moveTasks(list.map((key) => ({ task: key, project: project! })));
    return answer(moved, [t('cli.transferred', { n: moved.tasks?.length ?? list.length, subtasks: moved.subtasks ?? 0 }), ...(moved.tasks ?? []).map((one) => `- ${one.key} ${one.title}`)].join('\n'));
  });
  add(task, 'archive <key>', NOTE, async (session, [key], options) => {
    const archived = await session.api.archiveTask(key!, note(options));
    await session.forgetTask(archived.id);
    return oneTask(archived);
  });
  add(task, 'restore <key>', {}, async ({ api }, [key]) => oneTask(await api.restoreTask(key!)));

  const comment = group('comment');
  add(comment, 'add <ref> <markdown>', { '--attach <file>': 'opt.attach', '--alt <text>': 'opt.alt', ...NOTE }, async (session, [ref, text], options) => {
    const place = await target(session.api, ref!);
    let body = markdown(session, text)!;
    if (str(options.attach)) body = `${body.trimEnd()}\n\n${fileLine(await upload(session, str(options.attach)!, place.space, str(options.alt)))}`;
    const created = await session.api.addComment({ target_type: place.type, target: place.id, body, ...note(options) });
    return answer(created, show.commentText(created));
  });
  add(comment, 'list <ref>', {}, async ({ api }, [ref]) => {
    const place = await target(api, ref!);
    const list = await api.comments(place.type, place.id);
    return answer(list, list.length ? [t('show.data'), ...list.map(show.commentText)].join('\n\n') : t('show.none'));
  });

  const page = group('page');
  add(page, 'show [ref]', {}, async (session, [ref]) => {
    const place = await target(session.api, ref ?? (await session.api.project(await session.projectHere())).project.key);
    const document = await session.api.document(place.document);
    return answer(document, show.pageText(place.title, document));
  });
  add(page, 'add <project> <title>', { '--file <file>': 'opt.file', ...NOTE }, async (session, [project, title], options) => {
    const file = str(options.file);
    const created = await session.api.createPage(project!, { title: title!, body: file && markdown(session, read(file)), ...note(options) });
    return answer(created, `${project!.toUpperCase()}/${created.title}`);
  });
  add(page, 'edit <ref>', { '--append <markdown>': 'opt.append', '--under <heading>': 'opt.under', '--replace <text>': 'opt.replace', '--with <markdown>': 'opt.with', '--section <heading>': 'opt.section', '--text <markdown>': 'opt.text', ...NOTE }, async (session, [ref], options) => {
    const { append, under, replace, with: next, section, text } = options as Record<string, string | undefined>;
    let op: Input<'documentOp'>;
    if (append !== undefined) op = { op: 'append', text: markdown(session, append)!, heading: under };
    else if (replace !== undefined && next !== undefined) op = { op: 'replace', find: input(replace), replace: input(next) };
    else if (section !== undefined && text !== undefined) op = { op: 'replace_section', heading: section, text: markdown(session, text)! };
    else throw new UsageError(t('cli.error.option', { cmd, command: 'page edit' }));
    return saved(await session.api.editDocument((await target(session.api, ref!)).document, { ...op, ...note(options) }));
  });
  add(page, 'save <ref> <file>', { '--base <version>': 'opt.base' }, async (session, [ref, file], options) => {
    const base = Number(str(options.base) ?? NaN);
    if (!Number.isInteger(base)) throw new UsageError(t('cli.error.option', { cmd, command: 'page save' }));
    return saved(await session.api.saveDocument((await target(session.api, ref!)).document, { base_version: base, body: markdown(session, read(file!))! }));
  });
  add(page, 'history <ref>', {}, async ({ api }, [ref]) => {
    const versions = await api.versions((await target(api, ref!)).document);
    return answer(versions, versions.map((x) => `- ${t('show.version', { number: x.number ?? t('show.version.conflict'), id: x.id, author: x.author.name, age: show.age(x.created_at) })}`).join('\n') || t('show.none'));
  });
  add(page, 'restore <ref> <version>', {}, async ({ api }, [ref, version]) => {
    const { document } = await target(api, ref!);
    const found = (await api.versions(document)).find((x) => x.id === version || String(x.number) === version);
    if (!found) throw new UsageError(t('cli.error.choice', { option: 'version', value: version! }));
    return saved(await api.restoreVersion(document, found.id));
  });
  for (const name of ['lock', 'unlock'] as const) {
    add(page, `${name} <ref>`, {}, async ({ api }, [ref]) => {
      const place = await target(api, ref!);
      const found = place.type === 'task' ? undefined : (await api.project(ref!.split('/')[0]!)).pages.find((x) => x.document_id === place.document);
      if (!found) throw new UsageError(t('cli.error.reference', { ref: ref! }));
      return answer(await api.patchPage(found.id, { locked: name === 'lock' }), t('cli.ok'));
    });
  }

  const attachment = group('attachment');
  add(attachment, 'get <id>', { '--text': 'opt.frame.text', '--raw': 'opt.raw', '--out <file>': 'opt.out' }, async ({ api }, [id], options) => {
    const file = await api.attachment(id!);
    if (options.text) {
      const { text } = await api.attachmentText(file.id);
      return answer({ attachment: file, text }, [t('show.file', { name: file.name, author: file.author.name }), file.has_scripts && `[${t('show.scripts')}]`, show.quote(text)].filter(Boolean).join('\n\n'));
    }
    if (!options.raw) return answer(file, show.attachmentLine(file));
    const out = resolve(str(options.out) ?? basename(file.name));
    await save(await api.attachmentContent(file.id), out);
    return answer({ attachment: file, file: out }, `${t('show.file', { name: file.name, author: file.author.name })}${file.has_scripts ? ` [${t('show.scripts')}]` : ''}\n${out}`);
  });

  const project = group('project');
  add(project, 'list', { '--archived': 'opt.archived', '--space <name>': 'opt.space' }, async ({ api }, _, options) => {
    // Without --space, only the work: the spaces kept outside it, like Vida, stay out.
    const name = str(options.space)?.toLocaleLowerCase();
    const spaces = await api.spaces();
    const shown = (spaceId: string) => {
      const space = spaces.find((x) => x.id === spaceId);
      return name ? space?.name.toLocaleLowerCase() === name || space?.slug === name || spaceId === name : !space?.outside_work;
    };
    if (options.archived) {
      const archived = (await api.projects({ archived: true })).filter((x) => shown(x.space_id));
      return answer(archived, archived.map((x) => `- ${x.key} ${x.name} (${x.space})`).join('\n') || t('show.none'));
    }
    const projects = (await api.overview()).projects.filter((x) => shown(x.project.space_id));
    return answer(projects, projects.map(show.projectLine).join('\n\n') || t('show.none'));
  });
  const one = async (api: ApiClient, ref: string) => {
    const detail = await api.project(ref);
    return answer(detail, show.projectDetail(detail));
  };
  add(project, 'show [key]', {}, async (session, [key]) => one(session.api, await session.projectHere(key)));
  const ABOUT = { '--summary <text>': 'opt.summary', '--audience <text>': 'opt.audience', '--goal <text>': 'opt.goal', '--status <status>': 'opt.state', '--origin <tool>': 'opt.origin', '--inbox <on|off>': 'opt.inbox', ...NOTE } as const;
  const about = (options: Options) => ({ summary: str(options.summary), audience: str(options.audience), goal: str(options.goal), status: str(options.status) as 'active' | undefined, origin: str(options.origin) as 'local' | undefined, is_inbox: onOff('--inbox', str(options.inbox)), ...note(options) });
  const PLACE = { '--before <name>': 'opt.before', '--after <name>': 'opt.after' } as const;
  const place = (options: Options) => ({ before: str(options.before), after: str(options.after) });
  add(project, 'add <key> [name]', { '--space <name>': 'opt.space', '--page <file>': 'opt.page', ...ABOUT }, async (session, [key, name], options) => {
    const file = str(options.page);
    const created = await session.api.createProject({ key: name && key!.toUpperCase(), name: name ?? key!, space: str(options.space), page: file && markdown(session, read(file)), ...about(options) });
    return one(session.api, created.id);
  });
  add(project, 'edit <key>', { '--key <key>': 'opt.key', '--name <text>': 'opt.name', '--space <name>': 'opt.space', ...PLACE, ...ABOUT }, async ({ api }, [key], options) => one(api, (await api.patchProject(key!, { key: str(options.key)?.toUpperCase(), name: str(options.name), space: str(options.space), ...place(options), ...about(options) })).id));
  add(project, 'launch [key]', {}, async (session, [key]) => {
    const view = await session.api.launch(await session.projectHere(key));
    return answer(view, show.launch(view));
  });
  const iconText = ({ options }: { options: Attachment[] }) => (options.length ? `${t('cli.icons.options')}\n${options.map((file, i) => `${i + 1}. ${file.name}, ${show.size(file.size)}`).join('\n')}` : t('cli.icons.none'));
  add(project, 'link <key> [folder]', {}, async (session, [key, folder]) => {
    const { api, machine } = session;
    const path = realpathSync(resolve(folder ?? '.'));
    const repo = await api.linkRepo(key!, { machine, path, remote: await remoteOf(path) });
    const { project: linked, repos } = await api.project(key!);
    const space = (await api.spaces()).find((x) => x.id === linked.space_id);
    const icons = space?.find_icons && repos[0]?.id === repo.id ? await refreshIcons(session, linked.id, path) : null;
    return answer({ repo, icons }, [t('cli.linked', { key: linked.key, path, machine }), icons ? iconText(icons) : ''].filter(Boolean).join('\n'));
  });
  add(project, 'unlink', {}, async (session) => {
    const repo = await session.repoHere();
    if (!repo || repo.machine !== session.machine) throw new UsageError(t('cli.error.no_project', { cmd }));
    return answer(await session.api.unlinkRepo(repo.id), t('cli.ok'));
  });
  add(project, 'icon [key]', { '--refresh': 'opt.refresh', '--emoji <emoji>': 'opt.emoji', '--file <image>': 'opt.image', '--choose <number>': 'opt.choose', '--auto': 'opt.auto' }, async (session, [key], options) => {
    const { api, machine } = session;
    const detail = await api.project(await session.projectHere(key));
    const { id, space, space_id } = detail.project;
    if (options.refresh) {
      const repo = detail.repos.find((x) => x.machine === machine);
      if (!repo) throw new UsageError(t('show.repo.none'));
      if (!(await api.spaces()).find((x) => x.id === space_id)?.find_icons) throw new UsageError(t('cli.icons.off', { space }));
      const icons = await refreshIcons(session, id, repo.path);
      return answer(icons, iconText(icons));
    }
    const choice = str(options.choose);
    const chosen = choice === undefined ? undefined : detail.icon_options[Number(choice) - 1];
    if (choice !== undefined && !chosen) throw new UsageError(t('cli.error.choice', { option: '--choose', value: choice }));
    const change: Input<'icon'> | null = options.emoji ? { emoji: str(options.emoji) } : options.file ? { attachment_id: (await upload(session, str(options.file)!, space_id, undefined, 'logo')).id } : chosen ? { attachment_id: chosen.id } : options.auto ? {} : null;
    const { icon } = change ? await api.setIcon(id, change) : detail.project;
    const what = t('cli.icon', { what: icon.emoji ?? t(`cli.icon.${icon.source === 'emoji' ? 'chosen' : icon.source}`) });
    return answer({ icon, options: detail.icon_options }, change ? what : `${what}\n${iconText({ options: detail.icon_options })}`);
  });
  add(project, 'archive <key>', {}, async ({ api }, [key]) => answer(await api.archiveProject(key!), t('cli.ok')));
  add(project, 'restore <key>', {}, async ({ api }, [key]) => answer(await api.restoreProject(key!), t('cli.ok')));

  const space = group('space');
  add(space, 'list', { '--archived': 'opt.archived' }, async ({ api }, _, options) => {
    const spaces = await api.spaces({ archived: Boolean(options.archived) });
    return answer(spaces, spaces.map((x) => `- ${x.name} (${x.slug}): ${t(x.agents_can_read ? 'show.agents.yes' : 'show.agents.no')}${x.outside_work ? `, ${t('show.outside')}` : ''}`).join('\n') || t('show.none'));
  });
  add(space, 'add <name>', { '--agents <on|off>': 'opt.agents', '--outside <on|off>': 'opt.outside' }, async ({ api }, [name], options) =>
    answer(await api.createSpace({ name: name!, agents_can_read: onOff('--agents', str(options.agents)), outside_work: onOff('--outside', str(options.outside)) }), t('cli.ok')));
  add(space, 'edit <name>', { '--name <text>': 'opt.name', '--agents <on|off>': 'opt.agents', '--icons <on|off>': 'opt.icons', '--outside <on|off>': 'opt.outside', ...PLACE }, async ({ api }, [name], options) =>
    answer(await api.patchSpace(name!, { name: str(options.name), agents_can_read: onOff('--agents', str(options.agents)), find_icons: onOff('--icons', str(options.icons)), outside_work: onOff('--outside', str(options.outside)), ...place(options) }), t('cli.ok')));
  add(space, 'archive <name>', {}, async ({ api }, [name]) => answer(await api.archiveSpace(name!), t('cli.ok')));
  add(space, 'restore <name>', {}, async ({ api }, [name]) => answer(await api.restoreSpace(name!), t('cli.ok')));

  const life = group('life');
  add(life, 'list', { '--space <name>': 'opt.space' }, async ({ api }, _, options) => {
    const view = await api.life({ space: str(options.space) });
    return answer(view, show.lifeList(view));
  });
  add(life, 'add <text>', { '--space <name>': 'opt.space', ...NOTE }, async ({ api }, [text], options) => {
    const asked = str(options.space)?.toLocaleLowerCase();
    const spaces = (await api.spaces()).filter((x) => (asked ? x.name.toLocaleLowerCase() === asked || x.slug === asked : x.outside_work));
    const space = spaces[0];
    if (!space) throw new UsageError(t('cli.life.none', { cmd }));
    const project = (await api.projects()).find((x) => x.space_id === space.id);
    if (!project) throw new UsageError(t('cli.life.no_project', { space: space.name }));
    const created = await api.createTask({ title: input(text!), project: project.id, date_in_title: true, ...note(options) });
    const saidDay = created.due_date ? t('cli.life.dated', { day: longDay(created.due_date, dayOf()), space: space.name }) : t('cli.life.undated', { space: space.name });
    return answer(created, [saidDay, created.when?.has_time && t('cli.due.hour')].filter(Boolean).join('\n'));
  });
  add(life, 'remind', { '--since <moment>': 'opt.since', '--until <moment>': 'opt.until' }, async (session, _, options) => {
    const prefs = session.lifePrefs();
    if (prefs.hide) return answer([], t('cli.life.hidden'));
    const moment = (option: string, value: string | undefined) => {
      if (value === undefined) return undefined;
      if (Number.isNaN(Date.parse(value))) throw new UsageError(t('cli.error.choice', { option, value }));
      return new Date(value);
    };
    const until = moment('--until', str(options.until)) ?? new Date();
    const given = moment('--since', str(options.since));
    // The first time, the last day; after it, from where the last reading ended.
    const since = given ?? (prefs.checked ? new Date(prefs.checked) : new Date(until.getTime() - 86_400_000));
    const found = await session.api.lifeReminders(since, until);
    if (!given && !session.options.dryRun) session.saveLifePrefs({ ...prefs, checked: until.toISOString() });
    return answer(found, found.map((x) => t(`cli.life.${x.kind}`, { title: x.task.title, key: x.task.key })).join('\n') || t('cli.life.quiet'));
  });
  add(life, 'hide [state]', {}, async (session, [state]) => {
    const prefs = session.lifePrefs();
    const hide = onOff('hide', state) ?? prefs.hide;
    if (state !== undefined) session.saveLifePrefs({ ...prefs, hide });
    return answer({ hide }, t(hide ? 'cli.life.hide.on' : 'cli.life.hide.off'));
  });

  const device = group('device');
  add(device, 'pair <url> <code>', {}, async (session, [url, code]) => {
    const paired = await session.client(url!).pair({ code: code!, device_name: session.machine, program: 'tb' });
    const profile = session.options.profile ?? 'owner';
    session.saveProfile(profile, { url: url!, token: paired.token, instance_id: paired.instance_id }, false);
    return answer({ actor: paired.actor, instance_id: paired.instance_id, profile }, t('cli.paired', { url: url!, name: paired.actor.name, profile }));
  });
  add(device, 'code', {}, async ({ api, url }) => {
    const { code, expires_at, instance_id } = await api.pairingCode();
    const link = `tablero://pair?${new URLSearchParams({ u: url, c: code, i: instance_id })}`;
    return answer({ code, expires_at, link }, t('cli.code', { code, link, time: new Date(expires_at).toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' }) }));
  });

  const tokenLine = (x: TokenInfo) => `- ${x.id}  ${x.name} (${x.kind}), ${x.revoked_at ? t('show.revoked') : x.last_used_at ? t('show.used', { age: show.age(x.last_used_at) }) : t('show.unused')}`;
  const onlyDevice = async (api: ApiClient, id: string) => {
    if (!(await api.tokens()).some((x) => x.id === id && x.kind === 'device')) throw new UsageError(t('cli.error.device', { cmd, id }));
    return id;
  };
  add(device, 'list', {}, async ({ api }) => {
    const devices = (await api.tokens()).filter((x) => x.kind === 'device' && !x.revoked_at);
    return answer(devices, devices.map(tokenLine).join('\n'));
  });
  add(device, 'remove <id>', {}, async ({ api }, [id]) => answer(await api.revokeToken(await onlyDevice(api, id!)), t('cli.device.removed', { cmd, id: id! })));
  add(device, 'restore <id>', {}, async ({ api }, [id]) => answer(await api.restoreToken(await onlyDevice(api, id!)), t('cli.ok')));

  add(device, 'move <url>', {}, async (session, [url]) => {
    try {
      await session.api.moveTo(url!);
    } catch (error) {
      if (error instanceof ProofError) throw new UsageError(t('cli.error.proof', { url: url!, why: error.message }));
      throw error;
    }
    const me = await session.api.me();
    return answer({ url: session.api.url(), instance_id: me.instance_id, home: me.home }, t('cli.ok'));
  });

  const key = group('key');
  add(key, 'create <name>', { '--save <profile>': 'opt.save', '--integration': 'opt.integration' }, async (session, [name], options) => {
    const created = await session.api.createToken({ kind: options.integration ? 'integration' : 'agent', name: name! });
    const profile = str(options.save);
    if (!profile) return answer(created, t('cli.key.once', { name: name!, token: created.token }));
    session.saveProfile(profile, { url: session.api.url(), token: created.token, instance_id: session.api.place().instance_id }, true);
    return answer({ info: created.info, profile }, t('cli.key.saved', { name: name!, profile }));
  });
  add(key, 'list', {}, async ({ api }) => {
    const tokens = await api.tokens();
    return answer(tokens, tokens.map(tokenLine).join('\n'));
  });
  add(key, 'revoke <id>', {}, async ({ api }, [id]) => answer(await api.revokeToken(id!), t('cli.ok')));
  add(key, 'restore <id>', {}, async ({ api }, [id]) => answer(await api.restoreToken(id!), t('cli.ok')));

  add(program, 'storage', { '--video <mb>': 'opt.max.video', '--image <mb>': 'opt.max.image', '--html <mb>': 'opt.max.html', '--warn <gb>': 'opt.warn' }, async ({ api }, _, options) => {
    const change = Object.entries({
      video: amount('--video', str(options.video), 1e6),
      image: amount('--image', str(options.image), 1e6),
      html: amount('--html', str(options.html), 1e6),
      storageWarning: amount('--warn', str(options.warn), 1e9),
    }).filter(([, value]) => value !== undefined);
    const limits = change.length ? await api.setLimits(Object.fromEntries(change)) : (await api.me()).limits;
    const state = await api.storage();
    return answer({ ...state, limits }, t('cli.storage.now', { n: state.count, bytes: show.size(state.bytes), machine: state.machine, free: show.size(state.free), video: show.size(limits.video), image: show.size(limits.image), html: show.size(limits.html), warn: show.size(limits.storageWarning) }));
  });

  const jira = group('jira');
  const TOKEN = { '--token-file <file>': 'opt.token', '--expires <date>': 'opt.expires' } as const;
  const token = (options: Options) => {
    const value = secret(str(options.tokenFile));
    if (!value) throw new UsageError(t('cli.error.token'));
    return { token: value, expires_on: str(options.expires) ?? null };
  };
  add(jira, 'connect <site>', { '--email <email>': 'opt.email', ...TOKEN }, async ({ api }, [site], options) => {
    const email = str(options.email);
    if (!email) throw new UsageError(t('cli.error.option', { cmd, command: 'jira connect' }));
    const state = await api.connectJira({ site: site!, email, ...token(options) });
    return answer(state, show.jira(state));
  });
  add(jira, 'show', {}, async ({ api }) => {
    const state = await api.jira();
    return answer(state, show.jira(state));
  });
  add(jira, 'refresh', {}, async ({ api }) => {
    const state = await api.readJira();
    if (state.error) process.exitCode = 1;
    return answer(state, show.jira(state));
  });
  add(jira, 'key', TOKEN, async ({ api }, _, options) => {
    const state = await api.setJiraToken(token(options));
    return answer(state, show.jira(state));
  });
  add(jira, 'remove', {}, async ({ api }) => answer(await api.removeJira(), t('cli.jira.removed')));
  add(jira, 'columns [names...]', { '--reset': 'opt.reset' }, async ({ api }, [names], options) => {
    const list = (Array.isArray(names) ? (names as string[]) : []).map((x) => x.trim()).filter(Boolean);
    const state = options.reset ? await api.setJiraOrder(null) : list.length ? await api.setJiraOrder(list) : await api.jira();
    if (!state) throw new UsageError(t('error.jira_off'));
    return answer(state, show.jiraOrder(state));
  });

  const backup = group('backup');
  const PASSPHRASE = { '--passphrase-file <file>': 'opt.passphrase' } as const;
  const copies = (state: BackupState) => answer(state, show.backup(state));
  add(backup, 'status', {}, async ({ api }) => copies(await api.backupState()));
  add(backup, 'on', {}, async ({ api }) => copies(await api.patchBackups({ on: true })));
  add(backup, 'off', {}, async ({ api }) => copies(await api.patchBackups({ on: false })));
  add(backup, 'set', { '--hour <0-23>': 'opt.hour', '--weeks <2|6|26>': 'opt.weeks', '--max <gb>': 'opt.max', '--kept <on|off>': 'opt.kept' }, async ({ api }, _, options) => {
    const [hour, weeks] = [str(options.hour), str(options.weeks)];
    if (hour !== undefined && !/^(1?\d|2[0-3])$/.test(hour)) throw new UsageError(t('cli.error.choice', { option: '--hour', value: hour }));
    if (weeks !== undefined && !['2', '6', '26'].includes(weeks)) throw new UsageError(t('cli.error.choice', { option: '--weeks', value: weeks }));
    const max = amount('--max', str(options.max), 1e9);
    const change = { hour: hour === undefined ? undefined : Number(hour), weeks: weeks === undefined ? undefined : (Number(weeks) as BackupWeeks), max_gb: max && max / 1e9, kept: onOff('--kept', str(options.kept)) };
    if (Object.values(change).every((value) => value === undefined)) throw new UsageError(t('cli.error.option', { cmd, command: 'backup set' }));
    return copies(await api.patchBackups(change));
  });
  add(backup, 'places', {}, async ({ api }) => {
    const [{ places }, { disks, free }] = await Promise.all([api.backupState(), api.backupDisks()]);
    const found = [
      ...places.map((x) => `- ${x.address}${x.on ? ` (${t('cli.backup.place.on')}${free === null ? '' : `, ${t('cli.backup.place.free', { free: show.size(free) })}`})` : ''}`),
      ...disks.filter((x) => !places.some((y) => y.address === x.address)).map((x) => `- ${x.address} (${t('cli.backup.place.free', { free: show.size(x.free) })})`),
    ];
    return answer({ places, disks, free }, found.join('\n') || t('show.none'));
  });
  add(backup, 'place <address>', {}, async ({ api }, [address]) => copies(await api.setBackupPlace(address!)));
  add(backup, 'check <file>', {}, async ({ api }, [file]) => answer(await api.checkPassphrase(secret(file)!), t('cli.passphrase.right')));
  add(backup, 'passphrase <file>', { '--current-file <file>': 'opt.current' }, async ({ api }, [file], options) => answer(await api.setPassphrase({ passphrase: secret(file)!, current: secret(str(options.currentFile)) }), t('cli.passphrase.saved')));
  add(backup, 'create', { '--single <file>': 'opt.single', ...PASSPHRASE, '--plain': 'opt.plain' }, async ({ api }, _, options) => {
    const single = str(options.single);
    if (!single) {
      const made = await api.createBackup();
      return answer(made, t('cli.backup.done', { file: made.file, size: show.size(made.bytes), fresh: made.blobs_new, total: made.blobs_total, all: show.size(made.total_bytes) }));
    }
    const passphrase = secret(str(options.passphraseFile));
    if (!passphrase && !options.plain) throw new UsageError(t('cli.error.passphrase'));
    const file = resolve(single);
    await save(await api.singleBackup(passphrase), file);
    return answer({ file }, t('cli.backup.file', { file, size: show.size(statSync(file).size) }));
  });
  add(backup, 'verify', PASSPHRASE, async ({ api }, _, options) => {
    const result = await api.verifyBackup(secret(str(options.passphraseFile)));
    if (!result.ok) process.exitCode = 1;
    return answer(result, t(!result.ok ? 'cli.backup.bad' : result.opened ? 'cli.backup.opened' : 'cli.backup.ok', { copy: result.copy, n: result.blobs, missing: result.missing.length, damaged: result.damaged.length }));
  });
  // The server program does it: a restored board is a folder, and only that program opens one.
  backup
    .command('restore')
    .description(t('cli.backup.restore'))
    .requiredOption('--from <place>', t('opt.from'))
    .requiredOption('--data <folder>', t('opt.data'))
    .option('--copy <name>', t('opt.copy'))
    .option('--passphrase-file <file>', t('opt.passphrase'))
    .option('--backup-ssh-config <file>', t('opt.ssh'))
    .action(async (options: Record<string, string>, command: Command) => {
      const flags = command.options.flatMap((option) => (options[option.attributeName()] ? [option.long!, options[option.attributeName()]!] : []));
      const server = fileURLToPath(new URL('../../server/src/main.ts', import.meta.url));
      const child = spawn(process.execPath, [server, 'restore', ...flags, ...(command.optsWithGlobals().json ? ['--json'] : [])], { stdio: 'inherit' });
      process.exitCode = await new Promise<number>((done, fail) => child.on('error', fail).on('close', (code) => done(code ?? 1)));
    });

  const move = group('move');
  const PASS = { '--passphrase-file <file>': 'opt.passphrase', '--plain': 'opt.plain' } as const;
  const phrase = (options: Options): string | undefined => {
    const passphrase = secret(str(options.passphraseFile));
    if (!passphrase && !options.plain) throw new UsageError(t('cli.error.passphrase'));
    return passphrase;
  };
  const taken = async (api: ApiClient, result: TakeOver) => {
    const other = result.home.peer?.name ?? '';
    const text =
      result.result === 'done' ? t(result.brought === 1 ? 'cli.move.done.one' : result.brought ? 'cli.move.done' : 'cli.move.done.none',{ other, n: result.brought })
      : result.result === 'quiet' ? t('cli.move.quiet', { other })
      : show.moveProblem(result.result as Exclude<HomeProblem, 'unreachable'>, other);
    if (result.home.state !== 'open') process.exitCode = 5;
    return answer(result, lines(text, result.home.state === 'open' && !result.home.url && t('cli.home.url.none', { cmd })));
  };
  add(move, 'export <file>', PASS, async ({ api }, [file], options) => {
    const target = resolve(file!);
    await save(await api.singleBackup(phrase(options)), target);
    return answer({ file: target }, t('cli.move.exported', { file: target, size: show.size(statSync(target).size), cmd }));
  });
  add(move, 'open <file>', { ...PASS, '--alone': 'opt.alone' }, async ({ here: api }, [file], options) => {
    const content = await openAsBlob(resolve(file!)).catch(() => {
      throw new UsageError(t('cli.error.file', { file: file! }));
    });
    const copy = await api.restore(content, phrase(options));
    const result = await taken(api, await api.takeOver({ alone: options.alone === true || undefined }));
    return answer({ copy, ...(result.data as TakeOver) }, lines(t('cli.move.arrived', { projects: copy.projects, date: new Date(copy.created_at).toLocaleString('es') }), result.text));
  });
  add(move, 'take-over', { '--alone': 'opt.alone' }, async ({ here: api }, _, options) => taken(api, await api.takeOver({ alone: options.alone === true || undefined })));
  add(move, 'status', {}, async ({ api }) => {
    const info = await api.home();
    return answer(info, show.home(info));
  });
  add(move, 'close', { '--url <url>': 'opt.where' }, async ({ api }, _, options) => {
    const info = await api.closeHome({ url: str(options.url) });
    return answer(info, show.home(info));
  });

  const home = group('home');
  add(home, 'address [url]', {}, async ({ api }, [url]) => {
    const found = await api.homeAddress(url ? { url } : {});
    return answer(found, t(found.visible ? 'cli.address.saved' : 'cli.address.hidden', { url: found.url }));
  });

  return program;
}

const lines = (...parts: (string | false | null | undefined)[]): string => parts.filter(Boolean).join('\n');

/** Never writes over a file that was already there. */
async function save(response: Response, file: string): Promise<void> {
  if (existsSync(file)) {
    await response.body?.cancel();
    throw new UsageError(t('cli.error.exists', { file }));
  }
  try {
    await pipeline(Readable.fromWeb(response.body as never), createWriteStream(file, { flags: 'wx', mode: 0o600 }));
  } catch (error) {
    rmSync(file, { force: true });
    throw error;
  }
}
