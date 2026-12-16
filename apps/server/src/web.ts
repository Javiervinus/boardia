import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

/** Beside the code in one file (the server of the desktop app), or where `pnpm ui:build` leaves it. */
const beside = new URL('web/', import.meta.url);
export const WEB_FOLDER = fileURLToPath(existsSync(beside) ? beside : new URL('../../../packages/ui-web/dist', import.meta.url));

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
/** `next`: the address a closed home says the board went to. Its pages may ask it for the proof before they follow. */
const policy = (next: string | null) =>
  `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; frame-src 'self'; connect-src 'self'${next ? ` ${next}` : ''}; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

interface Page {
  body: Uint8Array<ArrayBuffer>;
  small: Uint8Array<ArrayBuffer> | null;
  type: string;
}

/** The web app, for any browser that reaches this server. It holds no data: those still ask for a key. */
export function webApp(folder: string, next: () => string | null = () => null): (path: string, gzip: boolean) => Promise<Response | null> {
  const assets = new Map<string, Page>();
  const read = async (path: string): Promise<Page | null> => {
    const type = TYPES[extname(path)];
    const file = normalize(join(folder, path));
    if (!type || !file.startsWith(normalize(folder + sep))) return null;
    const body = await readFile(file).catch(() => null);
    return body && { body: new Uint8Array(body), small: type.startsWith('font') || type === 'image/png' ? null : new Uint8Array(gzipSync(body)), type };
  };
  return async (path, gzip) => {
    const name = path === '/' ? '/index.html' : path;
    // The name of an asset changes with its content, so it never has to be read twice.
    const fixed = name.startsWith('/assets/');
    const page = assets.get(name) ?? (await read(name));
    if (!page) return null;
    if (fixed) assets.set(name, page);
    const small = gzip && page.small;
    return new Response(small || page.body, {
      headers: {
        'content-type': page.type,
        'cache-control': fixed ? 'public, max-age=31536000, immutable' : 'no-cache',
        'content-security-policy': policy(next()),
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
        vary: 'accept-encoding',
        ...(small && { 'content-encoding': 'gzip' }),
      },
    });
  };
}
