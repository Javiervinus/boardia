import { createHash, randomBytes, randomInt } from 'node:crypto';
import { BoardError, LIMITS, newId, PAIRING_ATTEMPTS, PAIRING_MINUTES, REVOKE_UNDO_MS, requiredText, t, type ActorKind, type ActorRef, type Input, type TokenInfo } from '@task-board/core';
import { and, asc, eq, gt, isNull, lt, sql } from 'drizzle-orm';
import { Ctx, notFound, type Caller } from './context.ts';
import type { Db } from './driver.ts';
import * as s from './schema.ts';

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
/** Without 0, O, 1, I, L or U, so it can be read aloud. */
const CODE_LETTERS = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
const plainCode = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, '');

type TokenRow = typeof s.tokens.$inferSelect;

function touch(db: Db, token: TokenRow): void {
  const now = Date.now();
  if (token.last_used_at && now - Date.parse(token.last_used_at) < 5 * 60_000) return;
  db.update(s.tokens).set({ last_used_at: new Date(now).toISOString() }).where(eq(s.tokens.id, token.id)).run();
}

export function authenticate(db: Db, secret: string): Caller | null {
  const found = db.select({ token: s.tokens, actor: s.actors }).from(s.tokens).innerJoin(s.actors, eq(s.actors.id, s.tokens.actor_id)).where(eq(s.tokens.hash, sha256(secret))).get();
  if (!found || !alive(found.token)) return null;
  touch(db, found.token);
  return { tokenId: found.token.id, actorId: found.actor.id, kind: found.actor.kind, name: found.actor.name, owner: found.token.kind === 'device', cli: secret.startsWith(CLI_PREFIX) };
}

const alive = (token: TokenRow) => !token.revoked_at && (!token.expires_at || token.expires_at > new Date().toISOString());
/** Asked all the time by who has the board open, so it also counts as using the key. */
export function tokenAlive(db: Db, tokenId: string): boolean {
  const token = db.select().from(s.tokens).where(eq(s.tokens.id, tokenId)).get();
  if (!token || !alive(token)) return false;
  touch(db, token);
  return true;
}

const dto = (c: Ctx, row: TokenRow): TokenInfo => ({
  id: row.id,
  kind: row.kind,
  name: row.name,
  hint: row.hint,
  actor: c.actor(row.actor_id),
  created_at: row.created_at,
  expires_at: row.expires_at,
  revoked_at: row.revoked_at,
  last_used_at: row.last_used_at,
});

export function ensureActor(db: Db, kind: ActorKind, name: string): string {
  const found = db.select().from(s.actors).where(and(eq(s.actors.kind, kind), eq(s.actors.name, name))).get();
  if (found) return found.id;
  const id = newId();
  db.insert(s.actors).values({ id, kind, name, created_at: new Date().toISOString() }).run();
  return id;
}

/** The key of the `tb` program says so in itself, so the server knows it without another column. */
const CLI_PREFIX = 'tb_cli_';

function addToken(c: Ctx, input: { kind: TokenRow['kind']; name: string; actorId: string; expiresAt?: string | null; cli?: boolean }): { token: string; info: TokenInfo } {
  const secret = `${input.cli ? CLI_PREFIX.slice(0, -1) : `tb_${input.kind === 'device' ? 'dev' : input.kind}`}_${randomBytes(32).toString('base64url')}`;
  const row: TokenRow = {
    id: newId(),
    actor_id: input.actorId,
    kind: input.kind,
    name: input.name,
    hash: sha256(secret),
    hint: secret.slice(-4),
    created_by_id: c.caller.actorId,
    created_at: c.now,
    expires_at: input.expiresAt ? new Date(input.expiresAt).toISOString() : null,
    revoked_at: null,
    last_used_at: null,
  };
  c.db.insert(s.tokens).values(row).run();
  c.emit({ entity: 'token', id: row.id, op: 'created', changes: { name: [null, row.name] } });
  return { token: secret, info: dto(c, row) };
}

export function createToken(c: Ctx, input: Input<'createToken'>): { token: string; info: TokenInfo } {
  c.requireOwner();
  const name = requiredText(t('field.name'), input.name, LIMITS.title);
  return addToken(c, { kind: input.kind, name, actorId: ensureActor(c.db, input.kind, name), expiresAt: input.expires_at ?? null });
}

export function listTokens(c: Ctx): TokenInfo[] {
  c.requireOwner();
  return c.db.select().from(s.tokens).orderBy(asc(s.tokens.created_at)).all().map((row) => dto(c, row));
}

export function revokeToken(c: Ctx, id: string): TokenInfo {
  c.requireOwner();
  const row = c.db.select().from(s.tokens).where(eq(s.tokens.id, id)).get();
  if (!row) throw notFound(id);
  if (row.revoked_at) return dto(c, row);
  c.db.update(s.tokens).set({ revoked_at: c.now }).where(eq(s.tokens.id, id)).run();
  c.emit({ entity: 'token', id, op: 'revoked', changes: { name: [row.name, null] } });
  return dto(c, { ...row, revoked_at: c.now });
}

/** The way back from a mistake. Later on, that device pairs again. */
export function restoreToken(c: Ctx, id: string): TokenInfo {
  c.requireOwner();
  const row = c.db.select().from(s.tokens).where(eq(s.tokens.id, id)).get();
  if (!row || (row.revoked_at && Date.parse(c.now) - Date.parse(row.revoked_at) > REVOKE_UNDO_MS)) throw notFound(id);
  if (!row.revoked_at) return dto(c, row);
  c.db.update(s.tokens).set({ revoked_at: null }).where(eq(s.tokens.id, id)).run();
  c.emit({ entity: 'token', id, op: 'restored', changes: { name: [null, row.name] } });
  return dto(c, { ...row, revoked_at: null });
}

export const tokenRow = (c: Ctx, id: string): TokenRow | undefined => c.db.select().from(s.tokens).where(eq(s.tokens.id, id)).get();

/** The device that brought a copy keeps its key in the board that came in it. */
export function adoptToken(c: Ctx, row: TokenRow): void {
  if (tokenRow(c, row.id)) return;
  c.db.insert(s.tokens).values({ ...row, actor_id: c.caller.actorId, created_by_id: c.caller.actorId }).run();
  c.emit({ entity: 'token', id: row.id, op: 'created', changes: { name: [null, row.name] } });
}

export function createPairingCode(c: Ctx): { code: string; expires_at: string } {
  c.requireOwner();
  const letters = Array.from({ length: 8 }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join('');
  const expires_at = new Date(Date.parse(c.now) + PAIRING_MINUTES * 60_000).toISOString();
  c.db.delete(s.pairingCodes).where(lt(s.pairingCodes.expires_at, c.now)).run();
  c.db.insert(s.pairingCodes).values({ id: newId(), hash: sha256(letters), created_at: c.now, expires_at }).run();
  return { code: `${letters.slice(0, 4)}-${letters.slice(4)}`, expires_at };
}

/** Returns null on a wrong code: the failed try has to be saved, so it cannot throw inside the transaction. */
export function pair(c: Ctx, input: Input<'pair'>): { token: string; actor: ActorRef } | null {
  const open = and(isNull(s.pairingCodes.used_at), gt(s.pairingCodes.expires_at, c.now), lt(s.pairingCodes.attempts, PAIRING_ATTEMPTS));
  const code = c.db.select().from(s.pairingCodes).where(and(open, eq(s.pairingCodes.hash, sha256(plainCode(input.code))))).get();
  if (!code) {
    c.db.update(s.pairingCodes).set({ attempts: sql`${s.pairingCodes.attempts} + 1` }).where(open).run();
    return null;
  }
  c.db.update(s.pairingCodes).set({ used_at: c.now }).where(eq(s.pairingCodes.id, code.id)).run();
  const { token } = addToken(c, { kind: 'device', name: requiredText(t('field.name'), input.device_name, LIMITS.title), actorId: c.caller.actorId, cli: input.program === 'tb' });
  return { token, actor: c.actor(c.caller.actorId) };
}
