import { realpathSync, statSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { basename, dirname, extname, join, relative, sep } from 'node:path';

/**
 * Looks for the logo of a project in its folder: an image named icon, logo or favicon, better with
 * the name or the initials of the project, and better still when it is the AppIcon of an app.
 */
const SKIPPED = new Set('node_modules .git .build build dist DerivedData Pods .next .expo vendor target .venv venv __pycache__ .turbo coverage out .output .cache .swiftpm .gradle tmp logs .wrangler .svelte-kit'.split(' '));
const EXTENSIONS: Record<string, number> = { '.png': 8, '.svg': 4, '.ico': -2, '.jpg': 0, '.jpeg': 0, '.webp': 0 };
/** Words that many repositories share. */
const GENERIC = new Set('app apps web site api platform server client mobile admin portal front frontend backend landing core main monorepo'.split(' '));
/** Variants that disappear on one of the two backgrounds, or that are not the icon. */
const BAD_WORDS = 'splash banner background bg adaptive monochrome maskable foreground screenshot og social white blanco black negro'.split(' ');
const BAD_FOLDERS = 'mockup captur screenshot audit qa- fixture test example sample'.split(' ');
const MAX_DEPTH = 4;
const MAX_ENTRIES = 15_000;
const MAX_BYTES = 1024 * 1024;

interface ProjectName {
  words: string[];
  initials: string | null;
}

/** `AcmeLogo-white@2x` gives acme, logo, white, 2x. */
export const words = (name: string): string[] => name.replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

export function projectName(name: string): ProjectName {
  const all = words(name);
  return { words: all.filter((word) => [...word].length >= 3 && !GENERIC.has(word)), initials: all.length >= 2 ? all.map((word) => [...word][0]).join('') : null };
}

/** `path` is relative to the project. Null when the file is not a logo. */
export function iconScore(path: string, project: ProjectName): number | null {
  const extension = extname(path).toLowerCase();
  if (!(extension in EXTENSIONS)) return null;
  const tokens = words(basename(path, extname(path)));
  const folder = dirname(path).toLowerCase();
  let score = 0;
  if (folder.includes('appicon') || tokens.includes('appicon')) score += 50;
  if (tokens.some((x) => ['icono', 'isotipo'].includes(x) || (x.endsWith('icon') && x !== 'favicon'))) score += 30;
  if (tokens.some((x) => x.startsWith('logo') || x === 'imagotipo')) score += 20;
  if (tokens.includes('favicon')) score += 12;
  if (!score) return null;
  if (tokens.some((x) => project.words.some((word) => x.includes(word)))) score += 35;
  if (project.initials && tokens.includes(project.initials)) score += 25;
  score -= 25 * BAD_WORDS.filter((x) => tokens.includes(x)).length;
  score -= 30 * BAD_FOLDERS.filter((x) => folder.includes(x)).length;
  score += EXTENSIONS[extension]!;
  if (tokens.some((x) => x.includes('1024') || x.includes('512'))) score += 6;
  if (tokens.some((x) => ['16', '16x16', '32', '32x32'].includes(x))) score -= 6;
  return score - 3 * (path.split(sep).length - 1);
}

/** The best candidates, best first. Nothing outside of the folder is taken, not even through a link. */
export async function findIcons(root: string, limit = 3): Promise<string[]> {
  const home = realpathSync(root);
  const project = projectName(basename(home));
  const queue = [{ folder: home, depth: 0 }];
  const found: { path: string; score: number }[] = [];
  let visited = 0;
  for (let next = queue.shift(); next && visited < MAX_ENTRIES; next = queue.shift()) {
    const names = await readdir(next.folder).catch(() => []);
    for (const name of names.sort()) {
      visited++;
      const path = join(next.folder, name);
      try {
        const real = realpathSync(path);
        if (!real.startsWith(home + sep)) continue;
        const info = statSync(real);
        if (info.isDirectory()) {
          // Xcode catalogs are opened even when they are deeper. The parts of an `.icon` are loose layers.
          const catalog = /\.(xcassets|appiconset)$/.test(name);
          if ((next.depth < MAX_DEPTH || catalog) && !name.endsWith('.icon') && !SKIPPED.has(name) && (!name.startsWith('.') || name === '.github')) queue.push({ folder: path, depth: next.depth + 1 });
        } else if (info.isFile() && info.size > 0 && info.size <= MAX_BYTES) {
          const score = iconScore(relative(home, path), project);
          if (score !== null) found.push({ path, score });
        }
      } catch {
        // A broken link, or a file that went away meanwhile.
      }
    }
  }
  return found.sort((a, b) => b.score - a.score).slice(0, limit).map(({ path }) => path);
}
