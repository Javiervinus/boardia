#!/usr/bin/env node
// A pretend `tailscale` for the tests. It keeps what it serves in state.json, next to itself.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';

const file = join(dirname(process.argv[1]), 'state.json');
const state = JSON.parse(readFileSync(file, 'utf8'));
const args = process.argv.slice(2);
state.calls = [...(state.calls ?? []), args.join(' ')];
writeFileSync(file, JSON.stringify(state));
const fail = (text) => {
  process.stderr.write(`${text}\n`);
  process.exit(1);
};

if (state.off) fail('failed to connect to local tailscaled; it doesn\'t appear to be running');
if (args[0] === 'status') {
  process.stdout.write(JSON.stringify({ BackendState: 'Running', CertDomains: state.https === false ? null : [state.name], Self: { DNSName: `${state.name}.` } }));
} else if (args[0] === 'serve' && args[1] === 'status') {
  process.stdout.write(JSON.stringify({ Web: state.web ?? {}, ...(state.funnel && { AllowFunnel: state.funnel }) }));
} else if (args[0] === 'serve') {
  if (state.denied) fail('Access denied: serve config denied');
  if (state.https === false) fail('Serve is not enabled on your tailnet.\nTo enable, visit:\n\n         https://login.tailscale.com/f/serve?node=n7Example');
  const port = /--https=(\d+)/.exec(args.join(' '))[1];
  state.web = { ...state.web, [`${state.name}:${port}`]: { Handlers: { '/': { Proxy: args.at(-1) } } } };
  writeFileSync(file, JSON.stringify(state));
} else fail(`unknown: ${args.join(' ')}`);
