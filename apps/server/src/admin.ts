import { existsSync } from 'node:fs';
import { createPairingCode, Store } from '@task-board/db';
import { BoardError } from '@task-board/core';
import { DataFolder, SecretsFile, takeLock } from './config.ts';

/** Creates the board and returns the code for the first device of the owner. */
export function initialize(data: string, ownerName: string): { code: string; instanceId: string } {
  const folder = new DataFolder(data);
  if (existsSync(folder.database)) throw new BoardError('already_initialized');
  folder.prepare();
  new SecretsFile(folder);
  const store = Store.create(folder.database, ownerName);
  try {
    return { code: store.write(store.system, null, createPairingCode).code, instanceId: store.instanceId };
  } finally {
    store.close();
  }
}

/** The way back in when no device is left: only who can read the folder can run it. */
export async function rescuePairing(data: string): Promise<{ code: string; instanceId: string }> {
  const folder = new DataFolder(data);
  if (!existsSync(folder.database)) throw new BoardError('not_initialized');
  const lock = await takeLock(folder);
  try {
    const store = Store.open(folder.database);
    try {
      return { code: store.write(store.system, null, createPairingCode).code, instanceId: store.instanceId };
    } finally {
      store.close();
    }
  } finally {
    lock.release();
  }
}
