import { useQuery } from '@tanstack/react-query';
import { platform } from './platform/index.ts';
import { update } from './store.ts';
import { api, details } from './sync.ts';

/** Six words nobody chose. Every word is as likely as any other. */
export async function newPassword(): Promise<string> {
  const { WORDS } = await import('./strings/passphrase-es.ts');
  const fair = 2 ** 32 - (2 ** 32 % WORDS.length);
  const word = (): string => {
    const [n] = crypto.getRandomValues(new Uint32Array(1));
    return n! < fair ? WORDS[n! % WORDS.length]! : word();
  };
  return Array.from({ length: 6 }, word).join(' ');
}

/** The one that is on the screen, or was typed in a browser. It is never written outside of the keychain. */
let held = '';
export const inHand = (): string => held;
export const hold = (text: string): void => update(() => (held = text));

/** Whether this device keeps it. The answer does not open the keychain. */
export const useKept = (board: string | undefined) => useQuery({ queryKey: ['password', board], queryFn: () => platform.passwords!.has(board!), enabled: !!platform.passwords && !!board, staleTime: Infinity });
const know = (board: string, here: boolean): void => void details.setQueryData(['password', board], here);

export async function keep(board: string, text: string): Promise<void> {
  if (!platform.passwords) return;
  await platform.passwords.write(board, text);
  know(board, true);
}

/** The one this device keeps, only if it still opens the copies. Null when there is none. */
export async function readPassword(board: string): Promise<string | null> {
  if (held) return held;
  const text = await platform.passwords?.read(board);
  if (!text) {
    if (platform.passwords) know(board, false);
    return null;
  }
  await api().checkPassphrase(text);
  return text;
}
export const forgetHere = (board: string): void => know(board, false);
