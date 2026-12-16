/** Serves the desktop test: a throwaway board, a trap frame and a place for the results. `node scripts/lab-server.ts [seconds] [label]` */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { createClient, FRAME_CSP } from '../packages/core/src/index.ts';
import { initialize, startServer } from '../apps/server/src/index.ts';

const [seconds = '20', label = 'lab'] = process.argv.slice(2);
const PORT = Number(process.env.LAB_PORT ?? 4632);
const folder = mkdtempSync(join(tmpdir(), 'task-board-lab-'));
const { code } = initialize(join(folder, 'data'), 'Ana');
writeFileSync(join(folder, 'data', 'config.json'), JSON.stringify({ origins: [`http://127.0.0.1:${PORT}`] }));
const board = await startServer({ data: join(folder, 'data'), port: Number(process.env.TASKBOARD_PORT ?? 4631) });
const { token } = await createClient({ url: board.url }).pair({ code, device_name: 'Prueba' });

const hits: string[] = [];
const trap = (name: string) => `http://127.0.0.1:${PORT}/hit/${name}`;
const TRAP = `<!doctype html><meta http-equiv="refresh" content="1;url=${trap('refresh')}"><link rel="stylesheet" href="${trap('css')}"><link rel="preconnect" href="${trap('pre')}"><link rel="prefetch" href="${trap('prefetch')}">
<style>@import url("${trap('import')}");@font-face{font-family:x;src:url("${trap('font')}")}body{background:url("${trap('background')}");font-family:x}</style>
<h1>Trampa</h1><img src="${trap('img')}" onerror="parent.postMessage('onerror','*')"><video src="${trap('video')}" autoplay></video><object data="${trap('object')}"></object><embed src="${trap('embed')}"><iframe src="${trap('frame')}"></iframe>
<svg><image href="${trap('svg')}"/><use href="${trap('use')}#a"/></svg><a href="${trap('ping')}" ping="${trap('ping')}">enlace</a><form action="${trap('form')}"><input autofocus onfocus="parent.postMessage('focus','*')"></form>
<script>parent.postMessage('script','*');fetch("${trap('fetch')}");top.location="${trap('top')}"</script><script src="${trap('script')}"></script>`;
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };

const lab = createServer((request, response) => {
  const { pathname } = new URL(request.url!, 'http://lab');
  const send = (body: string | Buffer, type = 'application/json', headers = {}) => response.writeHead(200, { 'content-type': type, 'access-control-allow-origin': '*', 'access-control-allow-methods': '*', 'access-control-allow-headers': '*', ...headers }).end(body);
  if (request.method === 'OPTIONS') return send('');
  if (pathname === '/config') return send(JSON.stringify({ board: board.url, token, seconds: Number(seconds), label }));
  if (pathname === '/trap') return send(TRAP, 'text/html; charset=utf-8', { 'content-security-policy': FRAME_CSP.rest });
  if (pathname.startsWith('/hit/')) {
    hits.push(pathname.slice(5));
    return send('');
  }
  if (pathname === '/hits') {
    if (request.method === 'DELETE') hits.length = 0;
    return send(JSON.stringify(hits));
  }
  if (pathname === '/report') {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      send('');
      const { done, results } = JSON.parse(body) as { done: boolean; results: unknown };
      writeFileSync(join(tmpdir(), `task-board-lab-${label}.json`), JSON.stringify(results, null, 1));
      if (done) setTimeout(() => void close(), 500);
    });
    return;
  }
  try {
    const file = normalize(pathname).replace(/^\/+/, '') || 'lab.html';
    send(readFileSync(join(import.meta.dirname, '../packages/ui-web/dist-lab', file)), TYPES[extname(file)] ?? 'application/octet-stream');
  } catch {
    response.writeHead(404).end();
  }
});
const close = async () => {
  lab.closeAllConnections();
  lab.close();
  await board.close();
  rmSync(folder, { recursive: true, force: true });
  process.exit(0);
};
process.on('SIGTERM', () => void close());
process.on('SIGINT', () => void close());
lab.listen(PORT, '127.0.0.1', () => console.log(`http://127.0.0.1:${PORT}/?lab=http://127.0.0.1:${PORT}`));
