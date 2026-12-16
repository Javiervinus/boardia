import type { HomeInfo, TokenInfo } from '@task-board/core';
import { s } from './strings/index.ts';

/** Who else has a key to the board: his iPhone, other devices and agents. This device does not count. */
export interface Seers {
  phones: number;
  devices: number;
  agents: number;
  /** Which drawings stand for them. */
  kinds: ('mac' | 'phone' | 'pc' | 'agent')[];
}

export function seers(tokens: TokenInfo[], me: string, now = Date.now()): Seers {
  const live = tokens.filter((t) => t.id !== me && !t.revoked_at && (!t.expires_at || Date.parse(t.expires_at) > now));
  const devices = live.filter((t) => t.kind === 'device');
  const phones = devices.filter((t) => /iphone/i.test(t.name)).length;
  const agents = live.length - devices.length;
  const kinds: Seers['kinds'] = [];
  if (devices.some((t) => /mac/i.test(t.name))) kinds.push('mac');
  if (phones) kinds.push('phone');
  if (devices.some((t) => /windows|\bpc\b/i.test(t.name))) kinds.push('pc');
  if (agents) kinds.push('agent');
  return { phones, devices: devices.length - phones, agents, kinds };
}

export type Kind = Seers['kinds'][number];

/** Which drawing stands for a key: agents and integrations are agents; a device says what it is in its name. */
export const kindOf = ({ kind, name }: Pick<TokenInfo, 'kind' | 'name'>): Kind => (kind !== 'device' ? 'agent' : /iPhone|iPad|Android/i.test(name) ? 'phone' : /\bmac/i.test(name) ? 'mac' : 'pc');

/** A device, or his agents together. `n`: how many keys it stands for. */
export interface Comer {
  id: string;
  kind: Kind;
  name: string;
  n: number;
}

/** A key used this long before the move is still expected at the new home. An older one is a forgotten device. */
const EXPECTED_MS = 30 * 86_400_000;

/**
 * Who already opens the board at this home since it opened, and who still looks for it at the old one. A key arrived when
 * it proved itself here, was made here, or was used here. A device paired again under the same name arrived too. This
 * device does not count.
 */
export function arrivals(tokens: TokenInfo[], me: string, home: Pick<HomeInfo, 'since' | 'arrived'>, now = Date.now()): { came: Comer[]; missing: Comer[] } {
  const since = home.since ? Date.parse(home.since) : now;
  const after = (at: string | null, from: number) => !!at && Date.parse(at) > from;
  const live = tokens.filter((t) => t.id !== me && !t.revoked_at && (!t.expires_at || Date.parse(t.expires_at) > now));
  const here = (t: TokenInfo) => home.arrived.includes(t.id) || after(t.created_at, since) || after(t.last_used_at, since);
  const came = live.filter(here);
  const names = new Set(came.filter((t) => t.kind === 'device').map((t) => t.name));
  const missing = live.filter((t) => !here(t) && !(t.kind === 'device' && names.has(t.name)) && after(t.last_used_at, since - EXPECTED_MS));
  const group = (list: TokenInfo[], id: string): Comer[] => {
    const devices = list.filter((t) => t.kind === 'device').map((t) => ({ id: t.id, kind: kindOf(t), name: t.name, n: 1 }));
    const agents = list.filter((t) => t.kind !== 'device');
    return agents.length ? [...devices, { id, kind: 'agent', name: agents.length === 1 ? agents[0]!.name : '', n: agents.length }] : devices;
  };
  return { came: group(came, 'agents-here'), missing: group(missing, 'agents-there') };
}

const join = (parts: string[]): string => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} y ${parts.at(-1)}`);

/** «tu iPhone y 3 agentes», for the line of the icon. Empty when nobody else sees it. */
export const counted = ({ phones, devices, agents }: Seers): string =>
  join([phones ? s.tray.phones(phones) : '', devices ? s.tray.devices(devices) : '', agents ? s.tray.agents(agents) : ''].filter(Boolean));

/** «tu iPhone y tus agentes», for what they would stop seeing. `many`: the verb goes in plural. */
export function named({ phones, devices, agents }: Seers): { who: string; many: boolean } {
  const parts = [phones ? s.tray.phonesAll(phones) : '', devices ? s.tray.devicesAll(devices) : '', agents ? s.tray.agentsAll(agents) : ''].filter(Boolean);
  return { who: join(parts), many: parts.length > 1 || phones > 1 || devices > 1 || agents > 1 };
}

/** The command that makes the board seen inside Tailscale, on its own port. Never Funnel. */
export const serveCommand = (port: string): string => `tailscale serve --bg --https=${port} http://127.0.0.1:${port}`;

/** The port of a board seen from this device, when it is on this device. */
export function localPort(url: string): string | null {
  try {
    const u = new URL(url);
    return ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname) ? u.port || '80' : null;
  } catch {
    return null;
  }
}
