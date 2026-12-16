// The names the command answers to, and the small files that open it. Used by install-cli.ts and build-cli.ts.
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BRAND } from '../packages/core/src/brand.ts';

export interface Names {
  command: string;
  /** The optional ones. */
  aliases: readonly string[];
}

/** For `parseArgs`: `--alias tb`, as many times as needed. */
export const ALIAS = { type: 'string', multiple: true, default: [] as string[] } as const;

/** The optional names that were asked for. The one that is the command now needs no asking. */
export function askedAliases(asked: readonly string[], { command, aliases }: Names = BRAND): string[] {
  const unknown = asked.find((name) => name !== command && !aliases.includes(name));
  if (unknown !== undefined) throw new Error(`«${unknown}» no es un alias. Se puede elegir: ${aliases.filter((name) => name !== command).join(', ')}.`);
  return aliases.filter((name) => name !== command && asked.includes(name));
}

/** Every launcher says it, so the next install knows which files are its own. */
const MARK = 'task-board launcher';

/** Follows a link, so a folder, a broken link or a file that cannot be read count as belonging to another program. */
function ours(file: string): boolean {
  try {
    return readFileSync(file, 'utf8').includes(MARK);
  } catch {
    return false;
  }
}
const exists = (file: string): boolean => lstatSync(file, { throwIfNoEntry: false }) !== undefined;

export interface Installed {
  written: string[];
  /** Files of another program. They are left as they were. */
  foreign: string[];
  /** Whether the command itself, and not only an alias, is there. */
  ready: boolean;
}

/** Writes the command, the aliases asked for and the ones that a former install left there. */
export function install(dir: string, main: string, asked: readonly string[], names: Names = BRAND, windows = process.platform === 'win32'): Installed {
  const wanted = askedAliases(asked, names);
  const quote = (path: string) => (windows ? `"${path}"` : `'${path.replaceAll("'", `'\\''`)}'`);
  const body = windows ? `@rem ${MARK}\r\n@${quote(process.execPath)} ${quote(main)} %*\r\n` : `#!/bin/sh\n# ${MARK}\nexec ${quote(process.execPath)} ${quote(main)} "$@"\n`;
  const at = (name: string) => join(dir, windows ? `${name}.cmd` : name);
  const aliases = names.aliases.filter((name) => name !== names.command && (wanted.includes(name) || ours(at(name))));

  mkdirSync(dir, { recursive: true });
  const result: Installed = { written: [], foreign: [], ready: false };
  for (const file of [names.command, ...aliases].map(at)) {
    if (exists(file) && !ours(file)) result.foreign.push(file);
    else {
      writeFileSync(file, body, { mode: 0o755 });
      result.written.push(file);
    }
  }
  result.ready = result.written.includes(at(names.command));
  return result;
}
