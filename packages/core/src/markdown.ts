import type { Definition, Nodes, Root, RootContent } from 'mdast';
import { toString } from 'mdast-util-to-string';
import remarkGfm, { type Options as GfmOptions } from 'remark-gfm';
import remarkParse from 'remark-parse';
import remarkStringify, { type Options as StringifyOptions } from 'remark-stringify';
import { unified } from 'unified';
import { SKIP, visit } from 'unist-util-visit';
import { BoardError } from './errors.ts';
import { isId } from './ids.ts';
import { LIMITS } from './limits.ts';
import { t, type MessageKey } from './strings/index.ts';
import { hiddenCharacter, lineAt, unifyText } from './text.ts';

export const DIALECT_VERSION = 1;

/** The server and the visual editor must use these same two objects. */
export const MARKDOWN_STRINGIFY: StringifyOptions = {
  bullet: '-',
  bulletOther: '*',
  bulletOrdered: '.',
  emphasis: '*',
  strong: '*',
  fence: '`',
  fences: true,
  incrementListMarker: true,
  listItemIndent: 'one',
  quote: '"',
  resourceLink: false,
  rule: '-',
  ruleRepetition: 3,
  ruleSpaces: false,
  setext: false,
};
export const MARKDOWN_GFM: GfmOptions = { singleTilde: false, tablePipeAlign: false, tableCellPadding: true };

const processor = unified().use(remarkParse).use(remarkGfm, MARKDOWN_GFM).use(remarkStringify, MARKDOWN_STRINGIFY).freeze();

export interface DialectIssue {
  line: number;
  reason: string;
  alternative: string;
  rule: string;
}

export interface CanonicalMarkdown {
  body: string;
  /** Ids named with `attachment:<id>`, without repeats. */
  attachments: string[];
}

export const parseMarkdown = (body: string): Root => processor.parse(body);
const stringify = (tree: Root): string => processor.stringify(tree).replace(/\n+$/, '');

const issue = (line: number, rule: string): DialectIssue => ({
  line,
  rule,
  reason: t(`dialect.${rule}` as MessageKey),
  alternative: t(`dialect.${rule}.alt` as MessageKey),
});

const FRONTMATTER = /^---[ \t]*\n(?:[\w-]+:.*\n(?:[ \t]+.*\n|- .*\n)*)+---[ \t]*(?:\n|$)/;
const CUSTOM_SYNTAX: [RegExp, string][] = [
  [/\[\[[^\[\]\n]+\]\]/, 'wikilink'],
  [/\$\$/, 'math'],
  [/(?<![\w=])==(?=[^\s=])[^\n=]*[^\s=]==(?![\w=])/, 'highlight'],
  [/(?<![\w+])\+\+(?=[^\s+])[^\n+]*[^\s+]\+\+(?![\w+])/, 'highlight'],
];

function schemeOf(url: string): string {
  return /^([a-z][a-z0-9+.-]*):/i.exec(url)?.[1]?.toLowerCase() ?? '';
}

function checkUrl(url: string, image: boolean): string | null {
  const scheme = schemeOf(url);
  if (scheme === 'attachment') return isId(url.slice('attachment:'.length)) ? null : 'attachment_id';
  if (image) return 'external_image';
  return ['http', 'https', 'mailto'].includes(scheme) ? null : 'scheme';
}

/** Reference links become direct links. A definition that nothing uses is text nobody sees. */
function inlineReferences(tree: Root, issues: DialectIssue[]): void {
  const definitions = new Map<string, { node: Definition; used: boolean }>();
  visit(tree, 'definition', (node) => {
    const line = node.position?.start.line ?? 1;
    if (definitions.has(node.identifier)) issues.push(issue(line, 'definition'));
    else definitions.set(node.identifier, { node, used: false });
  });
  visit(tree, (node, index, parent) => {
    if (!parent || index === undefined) return;
    if (node.type !== 'linkReference' && node.type !== 'imageReference') return;
    const found = definitions.get(node.identifier);
    if (!found) return;
    found.used = true;
    const { url, title } = found.node;
    const replacement: RootContent =
      node.type === 'linkReference'
        ? { type: 'link', url, title, children: node.children, position: node.position }
        : { type: 'image', url, title, alt: node.alt, position: node.position };
    (parent.children as RootContent[])[index] = replacement;
  });
  for (const { node, used } of definitions.values()) {
    if (!used) issues.push(issue(node.position?.start.line ?? 1, 'definition'));
  }
  visit(tree, 'definition', (_node, index, parent) => {
    if (!parent || index === undefined) return;
    parent.children.splice(index, 1);
    return [SKIP, index];
  });
}

function inspect(tree: Root, issues: DialectIssue[], attachments: Set<string>): void {
  visit(tree, (node: Nodes) => {
    const line = node.position?.start.line ?? 1;
    const values: (string | null | undefined)[] = [];
    switch (node.type) {
      case 'html':
        issues.push(issue(line, node.value.startsWith('<!--') ? 'comment' : 'html'));
        return;
      case 'footnoteDefinition':
      case 'footnoteReference':
        issues.push(issue(line, 'footnote'));
        return;
      case 'code':
        if (node.meta) issues.push(issue(line, 'code_meta'));
        values.push(node.lang, node.value);
        break;
      case 'inlineCode':
        values.push(node.value);
        break;
      case 'text':
        values.push(node.value);
        for (const [pattern, rule] of CUSTOM_SYNTAX) {
          const found = pattern.exec(node.value);
          if (found) issues.push(issue(line + lineAt(node.value, found.index) - 1, rule));
        }
        break;
      case 'link':
      case 'image': {
        const image = node.type === 'image';
        const rule = checkUrl(node.url, image);
        if (rule) issues.push(issue(line, rule));
        else if (schemeOf(node.url) === 'attachment') attachments.add(node.url.slice('attachment:'.length).toLowerCase());
        if (node.title) issues.push(issue(line, 'link_title'));
        if (node.type === 'link' && !toString(node).trim()) issues.push(issue(line, 'empty_link'));
        values.push(node.url, image ? (node as { alt?: string | null }).alt : null);
        break;
      }
    }
    for (const value of values) {
      const hidden = value ? hiddenCharacter(value) : null;
      if (value && hidden) issues.push({ ...issue(line, 'hidden'), reason: t('dialect.hidden.code', { code: hidden.code }) });
    }
  });
}

const contentOf = (tree: Root) => toString(tree, { includeImageAlt: true, includeHtml: true }).replace(/\s+/g, '');

/**
 * The only door for long texts. Returns the one form in which a text is stored, or throws with
 * the line, the reason and what to do instead. It never drops content.
 */
export function canonicalMarkdown(input: string): CanonicalMarkdown {
  const source = unifyText(input);
  if (source.length > LIMITS.document) {
    throw new BoardError('too_long', { field: t('field.body'), max: LIMITS.document, length: source.length });
  }
  const issues: DialectIssue[] = [];
  const attachments = new Set<string>();

  const hidden = hiddenCharacter(source);
  if (hidden) {
    issues.push({ ...issue(lineAt(source, hidden.index), 'hidden'), reason: t('dialect.hidden.code', { code: hidden.code }) });
  }
  if (FRONTMATTER.test(source)) issues.push(issue(1, 'frontmatter'));
  if (issues.length) throw dialectError(issues);

  const tree = parseMarkdown(source);
  inlineReferences(tree, issues);
  inspect(tree, issues, attachments);
  if (issues.length) throw dialectError(issues);

  const content = contentOf(tree);
  let body = stringify(tree);
  for (let pass = 0; pass < 3; pass++) {
    const again = parseMarkdown(body);
    const next = stringify(again);
    if (next === body) {
      if (contentOf(again) !== content) break;
      return { body, attachments: [...attachments] };
    }
    body = next;
  }
  throw dialectError([issue(1, 'unstable')]);
}

function dialectError(issues: DialectIssue[]): BoardError {
  const ordered = [...issues].sort((a, b) => a.line - b.line);
  const first = ordered[0]!;
  return new BoardError('dialect', { line: first.line, reason: first.reason, alternative: first.alternative }, { issues: ordered });
}

export type DocumentOp =
  | { op: 'replace'; find: string; replace: string }
  | { op: 'replace_section'; heading: string; text: string }
  | { op: 'append'; text: string; heading?: string | undefined };

interface Section {
  /** Offsets of the section body: after its heading line, and where the next equal or higher heading begins. */
  start: number;
  end: number;
}

function findSections(body: string, heading: string): Section[] {
  const tree = parseMarkdown(body);
  const wanted = /^(#{1,6})\s+(.*)$/.exec(heading.trim());
  const depth = wanted ? wanted[1]!.length : null;
  const name = toString(parseMarkdown(wanted ? wanted[2]! : heading)).trim();
  const sections: Section[] = [];
  tree.children.forEach((node, i) => {
    if (node.type !== 'heading' || toString(node).trim() !== name) return;
    if (depth !== null && node.depth !== depth) return;
    const next = tree.children.slice(i + 1).find((n) => n.type === 'heading' && n.depth <= node.depth);
    sections.push({ start: node.position!.end.offset!, end: next?.position?.start.offset ?? body.length });
  });
  return sections;
}

function oneSection(body: string, heading: string): Section {
  const sections = findSections(body, heading);
  const details = { current_body: body };
  if (!sections.length) throw new BoardError('anchor_missing', { anchor: heading }, details);
  if (sections.length > 1) throw new BoardError('anchor_ambiguous', { anchor: heading, n: sections.length }, details);
  return sections[0]!;
}

/** Adds text after a block. An item added to a list joins it instead of opening a looser one. */
function joinBlocks(before: string, added: string): string {
  const head = before.trimEnd();
  const tail = added.replace(/^\n+/, '').trimEnd();
  if (!head) return tail;
  const last = parseMarkdown(head).children.at(-1);
  const first = parseMarkdown(tail).children[0];
  const sameList = last?.type === 'list' && first?.type === 'list' && Boolean(last.ordered) === Boolean(first.ordered);
  return `${head}${sameList && !last.spread ? '\n' : '\n\n'}${tail}`;
}

/** Applies a partial edit on the latest text. The result still has to go through `canonicalMarkdown`. */
export function applyOp(body: string, op: DocumentOp): string {
  if (op.op === 'append') {
    if (!op.heading) return joinBlocks(body, op.text);
    if (!findSections(body, op.heading).length) {
      const title = /^#{1,6}\s/.test(op.heading.trim()) ? op.heading.trim() : `## ${op.heading.trim()}`;
      return joinBlocks(joinBlocks(body, title), op.text);
    }
    const { start, end } = oneSection(body, op.heading);
    const section = joinBlocks(body.slice(start, end), op.text).replace(/^\n+/, '');
    return `${body.slice(0, start)}\n\n${section}\n\n${body.slice(end)}`;
  }
  if (op.op === 'replace_section') {
    const { start, end } = oneSection(body, op.heading);
    return `${body.slice(0, start)}\n\n${unifyText(op.text).trim()}\n\n${body.slice(end)}`;
  }
  const exact = unifyText(op.find);
  if (!exact.trim()) throw new BoardError('empty', { field: 'find' });
  let find = exact;
  if (!body.includes(find)) {
    // What was written as `resume_note` is stored as `resume\_note`: look for the stored form too.
    try {
      find = canonicalMarkdown(exact).body;
    } catch {
      /* the plain search already failed */
    }
  }
  const count = find ? body.split(find).length - 1 : 0;
  if (count === 0) throw new BoardError('anchor_missing', { anchor: short(op.find) }, { current_body: body });
  if (count > 1) throw new BoardError('anchor_ambiguous', { anchor: short(op.find), n: count }, { current_body: body });
  const at = body.indexOf(find);
  return body.slice(0, at) + op.replace + body.slice(at + find.length);
}

const short = (text: string) => (text.length > 60 ? `${text.slice(0, 57)}…` : text);

/** Text without symbols, for search and previews. */
export const markdownText = (body: string): string => toString(parseMarkdown(body), { includeImageAlt: true });
