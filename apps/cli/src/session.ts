import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { git } from '@task-board/connectors';
import { BRAND, createClient, t, type ApiClient, type Follow, type Repo } from '@task-board/core';

export interface Profile {
  url: string;
  token: string;
  /** What this machine learned of the board, so it follows it when it moves and never goes back to an older home. */
  instance_id?: string | null;
  home_id?: string | null;
  term?: number;
  /** The address it had before the last move. */
  previous_url?: string;
}

interface Config {
  machine?: string;
  default?: string;
  profiles: Record<string, Profile>;
}

export interface GlobalOptions {
  json?: boolean;
  dryRun?: boolean;
  profile?: string;
}

/** A mistake in how the command was used. */
export class UsageError extends Error {}

/** Carries the first write of a `--dry-run` out of the client. */
export class DryRun extends Error {
  readonly request: { method: string; path: string; body: unknown };
  constructor(request: DryRun['request']) {
    super('dry run');
    this.request = request;
  }
}

/** No command shows these, not even to say what it would send. */
const SECRET = new Set(['passphrase', 'current', 'token', 'code']);
const SESSION_DAYS = 30;
const { env } = process;
const bare = (url: string): string => url.replace(/\/+$/, '').toLowerCase();

function saveJson(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(`${file}.${process.pid}`, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(`${file}.${process.pid}`, file);
}
const readJson = <T>(file: string, empty: T): T => (existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as T) : empty);

export interface LifePrefs {
  hide: boolean;
  /** The end of the last reading of reminders, ISO. */
  checked?: string;
}

/** What this machine remembers: its keys, the task of each session and the folder it runs in. */
export class Session {
  readonly cwd = realpathSync(process.cwd());
  readonly configFile = resolve(env.TASKBOARD_CONFIG || join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'task-board', 'config.json'));
  /** With its own config file, a board also keeps its own state. */
  readonly #state = env.TASKBOARD_CONFIG ? join(dirname(this.configFile), 'state') : join(env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'task-board');
  readonly options: GlobalOptions;
  readonly #config: Config;
  #api: ApiClient | undefined;
  #here: ApiClient | undefined;

  constructor(options: GlobalOptions) {
    this.options = options;
    this.#config = readJson<Config>(this.configFile, { profiles: {} });
  }

  get machine(): string {
    return this.#config.machine ?? hostname();
  }
  get profile(): string {
    return this.options.profile ?? (env.TASKBOARD_PROFILE || this.#config.default || 'owner');
  }
  get url(): string {
    const saved = this.#config.profiles[this.profile];
    // An address in the environment that the board left is the one it moved from.
    if (env.TASKBOARD_URL && saved?.previous_url && bare(env.TASKBOARD_URL) === bare(saved.previous_url) && !env.TASKBOARD_TOKEN) return saved.url;
    return env.TASKBOARD_URL || saved?.url || '';
  }
  get api(): ApiClient {
    return (this.#api ??= this.#connect());
  }
  /** The board at this address even when it moved away: taking it back happens here, not where it went. */
  get here(): ApiClient {
    return (this.#here ??= this.#connect(false));
  }

  #connect(follow = true): ApiClient {
    const saved = this.#config.profiles[this.profile];
    const token = env.TASKBOARD_TOKEN || saved?.token;
    // Taking the board back: the address it left, named in the environment, is where the work happens.
    const back = !follow && !env.TASKBOARD_TOKEN && env.TASKBOARD_URL && saved?.previous_url && bare(env.TASKBOARD_URL) === bare(saved.previous_url);
    const url = back ? saved!.previous_url! : this.url;
    // A saved key only goes to the address it was saved with, or to the one the board left.
    if (saved && !env.TASKBOARD_TOKEN && !back && bare(url) !== bare(saved.url)) throw new UsageError(t('cli.error.other_url', { url }));
    if (!url || !token) throw new UsageError(Object.keys(this.#config.profiles).length ? t('cli.error.profile', { profile: this.profile }) : t('cli.error.setup', { cmd: BRAND.command }));
    return this.client(url, token, follow ? this.#follow(env.TASKBOARD_TOKEN ? undefined : saved) : undefined);
  }

  /** Follows the board when its own home says it moved. A saved profile keeps the new address; a key from the environment only says it. */
  #follow(saved: Profile | undefined): Follow {
    const say = (text: string) => process.stderr.write(`${text}\n`);
    if (this.options.dryRun) saved = undefined;
    let told = false;
    return {
      ask: true,
      known: saved && { instance_id: saved.instance_id ?? null, home_id: saved.home_id ?? null, term: saved.term ?? 0 },
      learned: ({ instance_id, home_id, term }) => {
        if (saved) this.#keep({ ...saved, instance_id, home_id, term });
      },
      moved: ({ url, instance_id, home_id, term, previous_url }) => {
        if (saved) this.#keep({ ...saved, url, instance_id, home_id, term, previous_url });
        say(t(saved ? 'cli.followed' : 'cli.followed.env', { url }));
      },
      failed: (url, error) => {
        if (!told) say(t('cli.follow.failed', { url, why: error.message, here: this.url }));
        told = true;
      },
    };
  }

  #keep(profile: Profile): void {
    this.#config.profiles[this.profile] = profile;
    saveJson(this.configFile, this.#config);
  }

  client(url: string, token?: string, follow?: Follow): ApiClient {
    const pretend: typeof fetch = async (input, init) => {
      // The proof of an address changes nothing.
      if (!init?.method || init.method === 'GET' || String(input).endsWith('/api/v1/home/proof')) return fetch(input, init);
      throw new DryRun({ method: init.method, path: String(input).slice(url.replace(/\/+$/, '').length), body: typeof init.body === 'string' ? JSON.parse(init.body, (name, value) => (value && SECRET.has(name) ? '•••' : value)) : null });
    };
    return createClient({ url, token, follow, ...(this.options.dryRun && { fetch: pretend }) });
  }

  /** The first agent profile becomes the default, so everyday commands never use the key of the owner. */
  saveProfile(name: string, profile: Profile, agent: boolean): void {
    const first = agent && (!this.#config.default || this.#config.default === 'owner');
    this.#config.default = first ? name : (this.#config.default ?? name);
    this.#config.profiles[name] = profile;
    saveJson(this.configFile, this.#config);
  }

  /** One small file per session, because several agents run at the same time. */
  async #sessionFile(): Promise<string> {
    const key = env.TASKBOARD_SESSION || env.CLAUDE_CODE_SESSION_ID || `${this.profile}:${(await git(this.cwd, 'rev-parse', '--show-toplevel')) ?? this.cwd}`;
    return join(this.#state, 'sessions', `${createHash('sha256').update(`${this.url} ${key}`).digest('hex').slice(0, 32)}.json`);
  }
  async currentTask(): Promise<string | null> {
    return readJson<{ task?: string }>(await this.#sessionFile(), {}).task ?? null;
  }
  async rememberTask(id: string): Promise<void> {
    const file = await this.#sessionFile();
    saveJson(file, { task: id });
    for (const name of readdirSync(dirname(file))) {
      const other = join(dirname(file), name);
      if (Date.now() - statSync(other).mtimeMs > SESSION_DAYS * 86_400_000) rmSync(other, { force: true });
    }
  }
  async forgetTask(id: string): Promise<void> {
    if ((await this.currentTask()) === id) rmSync(await this.#sessionFile(), { force: true });
  }

  /** Whether Vida is hidden on this computer, and up to when its reminders were read. Never on the board nor in its copies. */
  lifePrefs = (): LifePrefs => readJson<LifePrefs>(join(this.#state, 'life.json'), { hide: false });
  saveLifePrefs = (value: LifePrefs): void => saveJson(join(this.#state, 'life.json'), value);

  iconChecks = (): Record<string, string> => readJson(join(this.#state, 'icons.json'), {});
  saveIconChecks = (value: Record<string, string>): void => saveJson(join(this.#state, 'icons.json'), value);

  /** The project linked to this folder. A worktree counts as its main folder, and a clone as any folder with the same remote. */
  async repoHere(): Promise<Repo | null> {
    const places = [this.cwd];
    const [common, top] = [await git(this.cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir'), await git(this.cwd, 'rev-parse', '--show-toplevel')];
    if (common && top) places.push(join(dirname(common), relative(top, this.cwd)));
    const repos = await this.api.repos();
    const here = repos
      .filter((repo) => repo.machine === this.machine && places.some((place) => `${place}${sep}`.startsWith(`${repo.path}${sep}`)))
      .sort((a, b) => b.path.length - a.path.length)[0];
    if (here) return here;
    const remote = await remoteOf(this.cwd);
    return (remote && repos.find((repo) => repo.remote === remote)) || null;
  }

  async projectHere(given?: string): Promise<string> {
    if (given) return given;
    const repo = await this.repoHere();
    if (!repo) throw new UsageError(t('cli.error.no_project', { cmd: BRAND.command }));
    return repo.project_id;
  }
}

/** The same repository gives the same text by https and by ssh, and a key inside the address is dropped. */
export async function remoteOf(folder: string): Promise<string | null> {
  const url = await git(folder, 'remote', 'get-url', 'origin');
  if (!url) return null;
  return url.replace(/^[a-z+]+:\/\//, '').replace(/^[^@/]*@/, '').replace(/^([^/:]+):(?!\d+\/)/, '$1/').replace(/(\.git)?\/*$/, '');
}
