import type { TokenInfo } from '@task-board/core';
import { describe, expect, it } from 'vitest';
import { arrivals, counted, localPort, named, seers, serveCommand } from '../src/reach.ts';

const NOW = Date.parse('2026-12-01T12:00:00Z');
const key = (id: string, kind: TokenInfo['kind'], name: string, more: Partial<TokenInfo> = {}): TokenInfo => ({
  id,
  kind,
  name,
  hint: 'abcd',
  actor: { id: 'owner', kind: 'person', name: 'Owner' },
  created_at: '2026-11-01T00:00:00Z',
  expires_at: null,
  revoked_at: null,
  last_used_at: null,
  ...more,
});

describe('who sees the board', () => {
  it('counts the others, never this device, a revoked key or an old one', () => {
    const tokens = [
      key('me', 'device', 'App · Mac'),
      key('p', 'device', 'iPhone de prueba'),
      key('w', 'device', 'App · Windows'),
      key('a1', 'agent', 'Agente uno'),
      key('a2', 'integration', 'Conector'),
      key('gone', 'agent', 'Agente viejo', { revoked_at: '2026-11-20T00:00:00Z' }),
      key('old', 'device', 'iPhone viejo', { expires_at: '2026-11-30T00:00:00Z' }),
    ];
    const them = seers(tokens, 'me', NOW);
    expect(them).toEqual({ phones: 1, devices: 1, agents: 2, kinds: ['phone', 'pc', 'agent'] });
    expect(counted(them)).toBe('tu iPhone, otro dispositivo y 2 agentes');
    expect(named(them)).toEqual({ who: 'tu iPhone, tu otro dispositivo y tus agentes', many: true });
  });

  it('says nothing when nobody else has a key', () => {
    const them = seers([key('me', 'device', 'App · Mac')], 'me', NOW);
    expect(counted(them)).toBe('');
    expect(named(them)).toEqual({ who: '', many: false });
  });

  it('keeps the verb singular for one phone', () => {
    expect(named(seers([key('p', 'device', 'iPhone')], 'me', NOW))).toEqual({ who: 'tu iPhone', many: false });
  });
});

describe('where the board lives', () => {
  it('knows a board on this device by its address', () => {
    expect(localPort('http://127.0.0.1:4630')).toBe('4630');
    expect(localPort('http://localhost:4641/')).toBe('4641');
    expect(localPort('https://home.example.ts.net:9444')).toBeNull();
    expect(localPort('not an address')).toBeNull();
  });

  it('serves only inside the tailnet, on the same port', () => {
    expect(serveCommand('4630')).toBe('tailscale serve --bg --https=4630 http://127.0.0.1:4630');
  });
});

describe('who already arrived at the new home', () => {
  const since = '2026-12-01T10:00:00Z';
  const used = (at: string) => ({ last_used_at: at });
  it('counts a key that proved itself, was made or was used here, and groups the agents', () => {
    const tokens = [
      key('me', 'device', 'App · Mac', used('2026-12-01T11:00:00Z')),
      key('p', 'device', 'iPhone de prueba', used('2026-11-30T09:00:00Z')),
      key('w', 'device', 'App · Windows', used('2026-11-30T09:00:00Z')),
      key('a1', 'agent', 'Agente uno', used('2026-12-01T10:30:00Z')),
      key('a2', 'agent', 'Agente dos', used('2026-11-30T09:00:00Z')),
      key('a3', 'integration', 'Conector', used('2026-11-29T09:00:00Z')),
      key('new', 'device', 'App · Linux', { created_at: '2026-12-01T10:05:00Z' }),
      key('forgotten', 'device', 'iPad viejo', used('2026-09-01T00:00:00Z')),
    ];
    const { came, missing } = arrivals(tokens, 'me', { since, arrived: ['w'] }, NOW);
    expect(came).toEqual([
      { id: 'w', kind: 'pc', name: 'App · Windows', n: 1 },
      { id: 'new', kind: 'pc', name: 'App · Linux', n: 1 },
      { id: 'agents-here', kind: 'agent', name: 'Agente uno', n: 1 },
    ]);
    expect(missing).toEqual([
      { id: 'p', kind: 'phone', name: 'iPhone de prueba', n: 1 },
      { id: 'agents-there', kind: 'agent', name: '', n: 2 },
    ]);
  });

  it('takes a device paired again under the same name as arrived', () => {
    const tokens = [key('p', 'device', 'iPhone', used('2026-11-30T09:00:00Z')), key('p2', 'device', 'iPhone', { created_at: '2026-12-01T11:00:00Z' })];
    expect(arrivals(tokens, 'me', { since, arrived: [] }, NOW).missing).toEqual([]);
  });
});
