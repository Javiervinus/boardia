import type { HomeProof } from './types.ts';

const encoder = new TextEncoder();
const hex = (bytes: ArrayBuffer): string => Array.from(new Uint8Array(bytes), (x) => x.toString(16).padStart(2, '0')).join('');

async function hmac(key: BufferSource, text: string): Promise<ArrayBuffer> {
  const secret = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', secret, encoder.encode(text));
}

/** An address is its origin: the same text on both sides, whatever was typed. */
export const homeAddress = (url: string): string => new URL(url).origin;

/** Only on this same computer an address may go without https. */
export const isLocalAddress = (url: string): boolean => new URL(url).hostname === '127.0.0.1';

/**
 * `who` tells the home which key asks without showing it, and `key` closes the answer. Both come from the hash of the key,
 * which is what the server keeps, so only a home with the database of this board can answer.
 */
export async function proofKeys(token: string): Promise<{ who: string; key: ArrayBuffer }> {
  const hash = await crypto.subtle.digest('SHA-256', encoder.encode(token));
  return { who: hex(await hmac(hash, 'tb-proof-id-v1')), key: await hmac(hash, 'tb-proof-v1') };
}

export const proofText = (nonce: string, proof: Omit<HomeProof, 'mac'>): string => [nonce, proof.instance_id, proof.home_id, proof.term, proof.state, proof.url ?? ''].join('\n');

export class ProofError extends Error {
  override name = 'ProofError';
}

/**
 * Asks an address to prove that it holds this board, before the key of the device goes there. It must answer as the
 * board the device knows, open, with a term not older than the one the device saw, and at the address that was asked.
 * Without a known board, only a gesture of the owner may ask: then the key alone proves it.
 */
export async function proveHome(address: string, token: string, known: { instance_id: string | null; term: number }, send: typeof fetch = fetch): Promise<HomeProof> {
  const base = homeAddress(address);
  const local = isLocalAddress(base);
  if (!base.startsWith('https://') && !local) throw new ProofError('https');
  const nonce = hex(crypto.getRandomValues(new Uint8Array(32)).buffer);
  const { who, key } = await proofKeys(token);
  let proof: HomeProof;
  try {
    const response = await send(`${base}/api/v1/home/proof`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ who, nonce }), signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new ProofError(`status ${response.status}`);
    proof = (await response.json()) as HomeProof;
  } catch (error) {
    throw error instanceof ProofError ? error : new ProofError('unreachable', { cause: error });
  }
  if (typeof proof?.mac !== 'string' || hex(await hmac(key, proofText(nonce, proof))) !== proof.mac) throw new ProofError('mac');
  if (!local && proof.url !== base) throw new ProofError('url');
  if (known.instance_id !== null && proof.instance_id !== known.instance_id) throw new ProofError('instance');
  if (proof.state !== 'open' || proof.term < known.term) throw new ProofError('term');
  return proof;
}
