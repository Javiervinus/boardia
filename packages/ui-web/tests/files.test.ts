import type { ApiClient } from '@task-board/core';
import { expect, test, vi } from 'vitest';

// Only what `theme()` and the uploads read.
vi.stubGlobal('document', { documentElement: { dataset: { theme: 'light' } } });
vi.stubGlobal('addEventListener', () => {});
const { configureFiles, fileLink } = await import('../src/files.ts');

const signed = (id: string) => ({ id, path: `/files/${id}`, expires_at: new Date(Date.now() + 3_600_000).toISOString(), attachment: { id } });

test('a logo asked before the app knows its server waits for it', async () => {
  // The picture of the last time is drawn first: its logos are asked with no server yet.
  const asked = Promise.all([fileLink('a'), fileLink('b')]);
  await new Promise((r) => setTimeout(r, 20));
  const signLinks = vi.fn(async ({ items }: { items: { id: string }[] }) => items.map(({ id }) => signed(id)));
  configureFiles({ signLinks } as unknown as ApiClient, 'https://board.example');
  const links = await Promise.race([asked, new Promise<null>((r) => setTimeout(() => r(null), 1_000))]);
  expect(links?.map((x) => x.url)).toEqual(['https://board.example/files/a', 'https://board.example/files/b']);
  expect(signLinks).toHaveBeenCalledTimes(1);
});
