import { createClient } from '@task-board/core';
import type { SavedServer } from './platform/index.ts';

/** Where this device keeps its key, and how it calls itself. */
export interface KeyPlace {
  store: { write(value: SavedServer | null): Promise<void> };
  name: string;
}

export async function keyFrom(address: string, code: string, name: string): Promise<{ saved: SavedServer; instance_id: string }> {
  const url = new URL(/^https?:\/\//.test(address.trim()) ? address.trim() : `https://${address.trim()}`).origin;
  const { token, instance_id } = await createClient({ url, token: '' }).pair({ code: code.trim(), device_name: name });
  return { saved: { url, token }, instance_id };
}

/**
 * The same board at another address. The saved key never travels to an address that could be anyone's: this device gets a new one with a code.
 * Null when another board answers, and then nothing changes.
 */
export async function pairAgain(address: string, code: string, here: { instance_id: string; token_id: string }, { store, name }: KeyPlace): Promise<SavedServer | null> {
  const { saved, instance_id } = await keyFrom(address, code, name);
  const there = createClient(saved);
  const same = instance_id === here.instance_id;
  if (same) await store.write(saved);
  const extra = same ? here.token_id : (await there.me().catch(() => null))?.token_id;
  if (extra) await there.revokeToken(extra).catch(() => {});
  return same ? saved : null;
}
