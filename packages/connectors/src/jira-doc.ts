import { unifyText, visibleText, type JiraBlock, type JiraInline } from '@task-board/core';

/**
 * Jira writes text as a tree of nodes (the Atlassian document format). Other people wrote it, so it is reduced to a
 * short list of known pieces, and anything else becomes a mark that says it is seen in Jira. No HTML ever comes out.
 */

interface Node {
  type?: unknown;
  text?: unknown;
  attrs?: Record<string, unknown>;
  marks?: { type?: unknown; attrs?: Record<string, unknown> }[];
  content?: unknown;
}

const MAX_DEPTH = 12;
const MAX_NODES = 5_000;
const MAX_TEXT = 100_000;

/** The files of the task, to find a picture by its name. */
export type FilesByName = Map<string, string | null>;

export function filesByName(files: { id: string; name: string }[]): FilesByName {
  const found: FilesByName = new Map();
  for (const { id, name } of files) found.set(name, found.has(name) ? null : id);
  return found;
}

const clean = (text: string) => visibleText(unifyText(text));
export const webLink = (url: unknown): string | undefined => {
  if (typeof url !== 'string' || url.length > 2_000 || !URL.canParse(url)) return undefined;
  const { protocol } = new URL(url);
  return protocol === 'https:' || protocol === 'http:' ? url : undefined;
};

export function jiraDoc(value: unknown, files: FilesByName): JiraBlock[] {
  let nodes = 0;
  let text = 0;
  const children = (node: Node): Node[] => (Array.isArray(node.content) ? (node.content as Node[]).filter((x) => x && typeof x === 'object') : []);

  const inline = (node: Node): JiraInline[] => {
    if (++nodes > MAX_NODES) return [];
    switch (node.type) {
      case 'text': {
        if (typeof node.text !== 'string') return [];
        const value = clean(node.text).slice(0, Math.max(0, MAX_TEXT - text));
        text += value.length;
        if (!value) return [];
        const piece: Extract<JiraInline, { type: 'text' }> = { type: 'text', text: value };
        for (const mark of Array.isArray(node.marks) ? node.marks : []) {
          if (mark?.type === 'strong') piece.bold = true;
          if (mark?.type === 'em') piece.italic = true;
          if (mark?.type === 'code') piece.code = true;
          const href = mark?.type === 'link' ? webLink(mark.attrs?.href) : undefined;
          if (href) piece.link = href;
        }
        return [piece];
      }
      case 'hardBreak':
        return [{ type: 'break' }];
      case 'mention': {
        const name = typeof node.attrs?.text === 'string' ? clean(node.attrs.text).replace(/^@/, '').slice(0, 200) : '';
        return name ? [{ type: 'mention', text: name }] : [];
      }
      case 'emoji': {
        const shown = typeof node.attrs?.text === 'string' ? node.attrs.text : typeof node.attrs?.shortName === 'string' ? node.attrs.shortName : '';
        return shown ? [{ type: 'emoji', text: clean(shown).slice(0, 40) }] : [];
      }
      case 'inlineCard': {
        const href = webLink(node.attrs?.url);
        return href ? [{ type: 'text', text: href, link: href }] : [];
      }
      default:
        return [];
    }
  };
  const line = (node: Node) => children(node).flatMap(inline);
  const plain = (node: Node): string => children(node).map((x) => (x.type === 'text' && typeof x.text === 'string' ? x.text : x.type === 'hardBreak' ? '\n' : '')).join('');

  const block = (node: Node, depth: number): JiraBlock[] => {
    if (++nodes > MAX_NODES) return [];
    if (depth > MAX_DEPTH) return [{ type: 'unknown' }];
    const inside = (x: Node) => children(x).flatMap((child) => block(child, depth + 1));
    switch (node.type) {
      case 'paragraph':
        return [{ type: 'paragraph', content: line(node) }];
      case 'heading': {
        const level = Number(node.attrs?.level);
        return [{ type: 'heading', level: Number.isInteger(level) && level >= 1 && level <= 6 ? level : 3, content: line(node) }];
      }
      case 'bulletList':
      case 'orderedList':
        return [{ type: 'list', ordered: node.type === 'orderedList', items: children(node).filter((x) => x.type === 'listItem').map(inside) }];
      case 'blockquote':
        return [{ type: 'quote', content: inside(node) }];
      case 'codeBlock': {
        const value = clean(plain(node)).slice(0, Math.max(0, MAX_TEXT - text));
        text += value.length;
        return [{ type: 'code', text: value }];
      }
      case 'rule':
        return [{ type: 'rule' }];
      case 'table':
        return [{ type: 'table', rows: children(node).filter((x) => x.type === 'tableRow').map((row) => children(row).filter((x) => x.type === 'tableCell' || x.type === 'tableHeader').map(inside)) }];
      case 'mediaSingle':
      case 'mediaGroup':
        return children(node).flatMap((media) => {
          // The id inside is of another service of Atlassian, not of the file: the name is what links them.
          const name = media.type === 'media' && typeof media.attrs?.alt === 'string' ? clean(media.attrs.alt).slice(0, 255) : '';
          return [{ type: 'image', name, attachment: (name && files.get(name)) || null }];
        });
      default: {
        // A line of text that came alone, outside a paragraph.
        const pieces = inline(node);
        return pieces.length ? [{ type: 'paragraph', content: pieces }] : [{ type: 'unknown' }];
      }
    }
  };

  const root = value && typeof value === 'object' ? (value as Node) : null;
  if (!root || root.type !== 'doc') return [];
  return children(root).flatMap((node) => block(node, 0));
}
