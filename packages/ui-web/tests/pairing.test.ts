import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { pairAgain } from '../src/pairing.ts';
import type { SavedServer } from '../src/platform/index.ts';

const SAVED: SavedServer = { url: 'http://127.0.0.1:1', token: 'saved-key-of-this-device' };
const here = { instance_id: 'board-1', token_id: 'token-1' };

/** Another server at a new address: it answers any code, and keeps everything it was sent. */
function fake(instance_id: string) {
  const heard: string[] = [];
  const server: Server = createServer((q, r) => {
    let body = '';
    q.on('data', (x) => (body += x)).on('end', () => {
      heard.push(`${q.method} ${q.url} ${JSON.stringify(q.headers)} ${body}`);
      r.setHeader('content-type', 'application/json');
      if (q.url === '/api/v1/pair') return r.end(JSON.stringify({ token: 'key-from-the-fake', instance_id, actor: { kind: 'device', id: 'd', name: 'd' } }));
      if (q.url === '/api/v1/me') return r.end(JSON.stringify({ token_id: 'token-at-the-fake' }));
      r.end('{}');
    });
  });
  return { heard, server, url: () => `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

const other = fake('board-2');
const copy = fake('board-1');
beforeAll(() => Promise.all([other, copy].map((x) => new Promise<void>((done) => x.server.listen(0, '127.0.0.1', done)))));
afterAll(() => Promise.all([other, copy].map((x) => new Promise((done) => x.server.close(done)))));

function keyPlace() {
  const kept = { value: SAVED as SavedServer | null };
  return { kept, place: { store: { write: async (value: SavedServer | null) => void (kept.value = value) }, name: 'Mac de prueba' } };
}

it('never sends the saved key to a new address, and keeps it when another board answers', async () => {
  const { kept, place } = keyPlace();
  expect(await pairAgain(other.url(), 'ABCD-EFGH', here, place)).toBeNull();
  expect(other.heard.length).toBeGreaterThan(0);
  expect(other.heard.join('\n')).not.toContain(SAVED.token);
  expect(kept.value).toEqual(SAVED);
});

it('does not send the saved key either to a server that says it is the same board', async () => {
  const { place } = keyPlace();
  await pairAgain(copy.url(), 'ABCD-EFGH', here, place);
  expect(copy.heard.length).toBeGreaterThan(0);
  expect(copy.heard.join('\n')).not.toContain(SAVED.token);
});
