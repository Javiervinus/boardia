import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { BoardError, BRAND, t } from '@task-board/core';
import { initialize, rescuePairing, restore, startServer } from './index.ts';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    data: { type: 'string' },
    owner: { type: 'string' },
    port: { type: 'string' },
    'backup-to': { type: 'string' },
    'backup-name': { type: 'string' },
    'backup-ssh-config': { type: 'string' },
    'backup-max-gb': { type: 'string' },
    'backup-hour': { type: 'string' },
    'passphrase-file': { type: 'string' },
    from: { type: 'string' },
    copy: { type: 'string' },
    json: { type: 'boolean' },
    'stop-with-parent': { type: 'boolean' },
  },
});

type Option = 'data' | 'port' | 'backup-to' | 'backup-name' | 'backup-ssh-config' | 'backup-max-gb' | 'backup-hour';
const option = (name: Option): string | undefined => values[name] ?? (process.env[`TASKBOARD_${name.toUpperCase().replaceAll('-', '_')}`] || undefined);

function number(name: Option, max: number): number | undefined {
  const text = option(name);
  if (text === undefined) return undefined;
  const value = Number(text);
  if (!(value >= 0 && value <= max)) throw new BoardError('invalid', { path: `--${name}`, message: text });
  return value;
}

async function run(): Promise<void> {
  const command = positionals[0];
  const data = option('data');
  if (!data || !command || !['init', 'serve', 'pair', 'restore'].includes(command)) {
    console.error(t('server.usage', { name: BRAND.name }));
    process.exitCode = 2;
    return;
  }
  const folder = resolve(data);
  const sshConfig = option('backup-ssh-config');
  if (command === 'init') {
    const created = initialize(folder, values.owner ?? t('actor.owner'));
    if (values.json) return console.log(JSON.stringify({ code: created.code, instance_id: created.instanceId }));
    console.log(t('server.created', { name: BRAND.name, folder }));
    console.log(t('server.code', { cmd: BRAND.command, code: created.code }));
  } else if (command === 'pair') {
    const { code, instanceId } = await rescuePairing(folder);
    console.log(values.json ? JSON.stringify({ code, instance_id: instanceId }) : t('server.code', { cmd: BRAND.command, code }));
  } else if (command === 'restore') {
    if (!values.from) throw new BoardError('empty', { field: '--from' });
    const passphrase = values['passphrase-file'] ? readFileSync(values['passphrase-file'] === '-' ? 0 : values['passphrase-file'], 'utf8').trim() : undefined;
    const result = await restore(values.from, folder, { passphrase, copy: values.copy, sshConfig });
    const { tables, blobs } = result.fingerprint;
    if (values.json) console.log(JSON.stringify(result));
    else console.log(t('server.restored', { folder, copy: result.copy, rows: Object.values(tables).reduce((sum, table) => sum + table.rows, 0), files: blobs.count }));
  } else {
    if (!existsSync(folder)) throw new BoardError('not_initialized');
    const maxGb = number('backup-max-gb', 1e6);
    const hour = number('backup-hour', 23);
    const server = await startServer({
      data: folder,
      port: number('port', 65_535),
      backup: { destination: option('backup-to') ?? null, name: option('backup-name'), sshConfig, ...(maxGb !== undefined && { maxBytes: maxGb * 1e9 }), ...(hour !== undefined && { hour }) },
    });
    console.log(t('server.listening', { name: BRAND.name, url: server.url }));
    const stop = () => void server.close().then(() => process.exit(0));
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    // The desktop app keeps this pipe open while it lives. Windows has no gentle signal, and an app that
    // crashed closes it all the same, so the server never stays alone.
    if (values['stop-with-parent']) process.stdin.once('close', stop).once('end', stop).resume();
  }
}

run().catch((error: unknown) => {
  console.error(error instanceof BoardError ? error.message : error);
  process.exitCode = 1;
});
