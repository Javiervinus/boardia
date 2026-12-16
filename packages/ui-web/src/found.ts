/** One result of ⌘K, as far as joining the two searches goes. */
export interface Joinable {
  /** Found by the server for what the words mean, not for the words. */
  meant?: boolean;
  /** Only an action of the app (new task, settings) has one: the server never finds those. */
  icon?: unknown;
}

/**
 * What the words found here, joined with what the server found (null when it has no search by meaning or did not
 * answer yet). Every word found here: those first, then what only the meaning adds. Only some of them: the order of the
 * server, where what is plainly meant goes before what shares a word by chance (it leaves that out), then the actions.
 */
export function joinFound<T extends Joinable>(words: { list: T[]; some: boolean }, server: T[] | null, keyOf: (item: T) => string, max: number): { list: T[]; byServer: boolean } {
  if (!server) return { list: words.list, byServer: false };
  if (words.some) {
    const there = new Set(server.map(keyOf));
    return { list: [...server, ...words.list.filter((x) => x.icon && !there.has(keyOf(x)))].slice(0, max), byServer: true };
  }
  const here = new Set(words.list.map(keyOf));
  return { list: [...words.list, ...server.filter((x) => x.meant && !here.has(keyOf(x)))].slice(0, max), byServer: false };
}
