import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { JiraHosts } from '@task-board/connectors';
import { createClient, type ApiClient, type ApiError } from '@task-board/core';
import { expect } from 'vitest';
import type { Embedder, RunningServer } from '../src/index.ts';
import * as source from '../src/index.ts';

/** With TASKBOARD_BUNDLE, the server is the one file the desktop app carries: node scripts/build-server.ts --test */
export const server: typeof source = process.env.TASKBOARD_BUNDLE ? await import(join(import.meta.dirname, '../../../dist/server/index.mjs')) : source;
const { initialize, startServer } = server;

export interface TestBoard {
  folder: string;
  data: string;
  copies: string;
  server: RunningServer;
  owner: ApiClient;
  ownerToken: string;
  agent: ApiClient;
  agentToken: string;
  close(): Promise<void>;
}

/** A real server on a free port, with an owner device and an agent. */
export async function testBoard(jira?: JiraHosts, embedder?: Embedder): Promise<TestBoard> {
  const folder = mkdtempSync(join(tmpdir(), 'task-board-server-'));
  const data = join(folder, 'data');
  const copies = join(folder, 'copies');
  const { code } = initialize(data, 'Dueño');
  const server = await startServer({ data, port: 0, backup: { destination: copies }, ...(jira && { jira }), ...(embedder && { embedder }) });
  const { token: ownerToken } = await createClient({ url: server.url }).pair({ code, device_name: 'Prueba' });
  const owner = createClient({ url: server.url, token: ownerToken });
  const { token: agentToken } = await owner.createToken({ kind: 'agent', name: 'Robot' });
  const agent = createClient({ url: server.url, token: agentToken });
  const board: TestBoard = {
    folder, data, copies, server, owner, ownerToken, agent, agentToken,
    async close() {
      await board.server.close();
      rmSync(folder, { recursive: true, force: true });
    },
  };
  return board;
}

export async function fails(promise: Promise<unknown>, code: string): Promise<ApiError> {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason as ApiError,
  );
  expect(error?.code ?? error?.message ?? 'no error').toBe(code);
  return error!;
}

/** The smallest valid PNG header with a size; enough for a server that never decodes images. */
export function png(width: number, height: number, extra = ''): Uint8Array<ArrayBuffer> {
  const bytes = Buffer.alloc(33 + extra.length);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).copy(bytes);
  bytes.write('IHDR', 12);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  bytes.write(extra, 33);
  return new Uint8Array(bytes);
}

/** A model of a few ideas, enough to tell what means the same: each word of an idea counts once. */
const IDEAS = [
  ['pasaje', 'vuelos', 'avion', 'aeropuerto', 'escala'],
  ['carro', 'auto', 'mecanico', 'llantas'],
];
export function fakeEmbedder(): Embedder & { asked: { texts: string[]; kind: string }[] } {
  const asked: { texts: string[]; kind: string }[] = [];
  const meaningOf = (text: string) => {
    const words = text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').split(/\W+/);
    const vector = Float32Array.from([...IDEAS.map((idea) => words.filter((word) => idea.includes(word)).length), 0.3]);
    const norm = Math.hypot(...vector);
    return vector.map((x) => x / norm);
  };
  return {
    model: 'ideas@1',
    asked,
    embed: async (texts, kind) => {
      asked.push({ texts, kind });
      return texts.map(meaningOf);
    },
    engine: () => ({ gpu: 'cuda', devices: ['Prueba'], gpuLayers: 13, threads: 2, lines: [] }),
    close: async () => undefined,
  };
}
