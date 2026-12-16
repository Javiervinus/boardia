import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';

/**
 * The Tailscale of this computer: who it is in the tailnet, and what it already serves. The home reads it to find its own
 * address, and with «Hacerlo visible» asks it once to serve the port of the board, inside the tailnet. Never `funnel`.
 */

export type TailscaleWhy = 'tailscale_missing' | 'tailscale_off' | 'tailscale_denied' | 'tailscale_https_off';

export class TailscaleProblem extends Error {
  readonly why: TailscaleWhy;
  /** Where to turn HTTPS on, when that is what is missing. */
  readonly link: string | null;
  constructor(why: TailscaleWhy, link: string | null = null) {
    super(why);
    this.why = why;
    this.link = link;
  }
}

/** One entry of `tailscale serve`: `https://<host>:<port>` takes to `target`. */
export interface ServeEntry {
  host: string;
  port: number;
  target: string;
  /** Open to the internet with Funnel. */
  funnel: boolean;
}

export interface Tailnet {
  /** The name of this computer in the tailnet, without the last dot. */
  name: string;
  entries: ServeEntry[];
}

const LOOK_MS = 10_000;
const SERVE_MS = 20_000;
const HTTPS_LINK = 'https://login.tailscale.com/admin/dns';

/** Where the program usually is when the app was not opened from a terminal, which gives it a short PATH. */
const PLACES: Record<string, string[]> = {
  darwin: ['/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/opt/homebrew/bin/tailscale', '/usr/local/bin/tailscale'],
  win32: ['C:\\Program Files\\Tailscale\\tailscale.exe'],
  linux: ['/usr/bin/tailscale', '/usr/local/bin/tailscale', '/usr/sbin/tailscale'],
};

interface Ran {
  code: number;
  out: string;
}

export class Tailscale {
  readonly #program: string | null;

  /** `program`: the one to run. Without it, `TASKBOARD_TAILSCALE` or the usual places of this system. */
  constructor(program?: string | null) {
    this.#program = program ?? process.env.TASKBOARD_TAILSCALE ?? null;
  }

  #find(): string {
    if (this.#program) return this.#program;
    return (PLACES[process.platform] ?? []).find((place) => existsSync(place)) ?? 'tailscale';
  }

  #run(args: string[], timeout: number): Promise<Ran> {
    return new Promise((done, fail) => {
      execFile(this.#find(), args, { timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, TS_NO_LOGS_NO_SUPPORT: '1' } }, (error, stdout, stderr) => {
        const failure = error as (NodeJS.ErrnoException & { killed?: boolean }) | null;
        if (failure?.code === 'ENOENT' || failure?.code === 'EACCES') return fail(new TailscaleProblem('tailscale_missing'));
        done({ code: failure ? (typeof failure.code === 'number' ? failure.code : 1) : 0, out: `${stdout}\n${stderr}` });
      });
    });
  }

  /** Who this computer is, and what it serves. Only reads. */
  async look(): Promise<Tailnet> {
    const status = await this.#run(['status', '--json'], LOOK_MS);
    const self = readJson<{ BackendState?: string; CertDomains?: string[] | null; Self?: { DNSName?: string } }>(status.out);
    if (!self) throw problemOf(status.out) ?? new TailscaleProblem('tailscale_off');
    if (self.BackendState !== 'Running' || !self.Self?.DNSName) throw new TailscaleProblem('tailscale_off');
    const name = self.Self.DNSName.replace(/\.$/, '').toLowerCase();
    if (!self.CertDomains?.length) throw new TailscaleProblem('tailscale_https_off', HTTPS_LINK);
    const served = await this.#run(['serve', 'status', '--json'], LOOK_MS);
    const config = readJson<ServeConfig>(served.out);
    if (!config) throw problemOf(served.out) ?? new TailscaleProblem('tailscale_off');
    return { name, entries: entriesOf(config) };
  }

  /** Serves the port of the board at the same port, with HTTPS, only inside the tailnet. Stays after a restart. */
  async serve(port: number): Promise<void> {
    const ran = await this.#run(['serve', '--bg', '--yes', `--https=${port}`, `http://127.0.0.1:${port}`], SERVE_MS);
    if (ran.code === 0) return;
    throw problemOf(ran.out) ?? new TailscaleProblem('tailscale_denied');
  }
}

interface ServeConfig {
  Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }>;
  AllowFunnel?: Record<string, boolean>;
}

function readJson<T>(text: string): T | null {
  const start = text.indexOf('{');
  if (start < 0) return null;
  try {
    return JSON.parse(text.slice(start, text.lastIndexOf('}') + 1)) as T;
  } catch {
    return null;
  }
}

/** Each served address, with where its root goes. */
export function entriesOf(config: ServeConfig): ServeEntry[] {
  return Object.entries(config.Web ?? {}).flatMap(([at, web]) => {
    const [, host, port] = /^(.+):(\d+)$/.exec(at) ?? [];
    const target = web.Handlers?.['/']?.Proxy;
    if (!host || !port || !target) return [];
    return [{ host: host.toLowerCase(), port: Number(port), target, funnel: Boolean(config.AllowFunnel?.[at]) }];
  });
}

/** True when an entry takes to this server, whichever way the target was written. */
export function reaches(entry: ServeEntry, port: number): boolean {
  const target = /^[a-z+]+:\/\//.test(entry.target) ? entry.target : `http://${entry.target}`;
  try {
    const url = new URL(target);
    return url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && Number(url.port || 80) === port && (url.pathname === '/' || url.pathname === '');
  } catch {
    return false;
  }
}

/** What the program said, as one of the reasons the screen knows. */
function problemOf(text: string): TailscaleProblem | null {
  const link = /https:\/\/login\.tailscale\.com\/\S+/.exec(text)?.[0] ?? null;
  if (/https?\b.*(not enabled|disabled)|(enable|turn on) https|serve is not enabled|certificates? (are|is) not/i.test(text)) return new TailscaleProblem('tailscale_https_off', link ?? HTTPS_LINK);
  if (/access denied|permission denied|operator|must be run as|requires root|not permitted/i.test(text)) return new TailscaleProblem('tailscale_denied');
  if (/failed to connect|is tailscaled running|connection refused|not running|logged out|needs ?login|NeedsLogin|Stopped/i.test(text)) return new TailscaleProblem('tailscale_off');
  return null;
}
