import { parse, type DefaultTreeAdapterTypes as Tree } from 'parse5';
import { BoardError } from './errors.ts';
import { t, type MessageKey } from './strings/index.ts';
import { visibleText } from './text.ts';

/** HTML frames: opaque files that the board paints isolated. This check helps the author; the browser sandbox is the border. */
export const FRAME_VALIDATOR_VERSION = 1;

export interface FrameIssue {
  line: number;
  rule: string;
  reason: string;
}

const FORBIDDEN_TAGS = new Set(['iframe', 'object', 'embed', 'base', 'link', 'frame', 'frameset', 'portal', 'applet']);
const URL_ATTRIBUTES = new Set(['src', 'href', 'xlink:href', 'poster', 'data', 'action', 'formaction', 'background', 'ping', 'manifest', 'longdesc', 'cite']);
const READABLE_ATTRIBUTES = ['alt', 'title', 'aria-label', 'aria-description', 'placeholder', 'value', 'label', 'summary', 'content'];

function* walk(node: Tree.Node): Generator<Tree.Node> {
  yield node;
  if ('content' in node) yield* walk((node as Tree.Template).content);
  if ('childNodes' in node) for (const child of node.childNodes) yield* walk(child);
}

const attributeName = (a: { name: string; prefix?: string | undefined }) => (a.prefix ? `${a.prefix}:${a.name}` : a.name).toLowerCase();

function externalCss(css: string): boolean {
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, '');
  if (/@import\b/i.test(plain)) return true;
  return [...plain.matchAll(/url\(\s*(['"]?)([^'")]*)/gi)].some(([, , url]) => !/^\s*(data:|#)/i.test(url ?? ''));
}

const hidesCss = (css: string) => /display\s*:\s*none|visibility\s*:\s*hidden/i.test(css);

export function inspectFrame(html: string): { hasScripts: boolean; issues: FrameIssue[] } {
  const document = parse(html, { sourceCodeLocationInfo: true });
  const issues: FrameIssue[] = [];
  const hiding: FrameIssue[] = [];
  let hasScripts = false;
  const add = (list: FrameIssue[], node: Tree.Node, rule: string, what = '') =>
    list.push({ line: node.sourceCodeLocation?.startLine ?? 1, rule, reason: t(`frame.${rule}` as MessageKey, { what }) });

  for (const node of walk(document)) {
    if (node.nodeName === '#comment') add(hiding, node, 'comment');
    if (!('tagName' in node)) continue;
    const tag = node.tagName.toLowerCase();
    const attributes = new Map(node.attrs.map((a) => [attributeName(a), a.value]));
    const text = node.childNodes.map((c) => ('value' in c ? c.value : '')).join('');

    if (FORBIDDEN_TAGS.has(tag)) add(issues, node, 'tag', tag);
    if (tag === 'meta' && attributes.has('http-equiv')) add(issues, node, 'tag', 'meta http-equiv');
    if (tag === 'script') hasScripts = true;
    if (tag === 'template') add(hiding, node, 'hidden', '<template>');
    if (tag === 'style') {
      if (externalCss(text)) add(issues, node, 'external', 'CSS');
      if (hidesCss(text)) add(hiding, node, 'hidden', 'display:none');
    }
    for (const [name, value] of attributes) {
      const url = value.trim();
      if (name.startsWith('on')) hasScripts = true;
      else if (name === 'srcset' || name === 'imagesrcset') {
        if (!/^data:/i.test(url)) add(issues, node, 'external', name);
      } else if (URL_ATTRIBUTES.has(name) && url) {
        const link = tag === 'a' || tag === 'area' || tag === 'form' || name === 'formaction';
        if (link ? !url.startsWith('#') : !/^(data:|#)/i.test(url)) add(issues, node, link ? 'link' : 'external', short(url));
      } else if (name === 'style') {
        if (externalCss(value)) add(issues, node, 'external', 'style');
        if (hidesCss(value)) add(hiding, node, 'hidden', 'display:none');
      } else if (name === 'hidden') add(hiding, node, 'hidden', 'hidden');
    }
  }
  // Showing and hiding is part of what a frame with scripts does, so there it is not an issue.
  if (!hasScripts) issues.push(...hiding);
  return { hasScripts, issues: issues.sort((a, b) => a.line - b.line) };
}

const short = (text: string) => (text.length > 60 ? `${text.slice(0, 57)}…` : text);

export function validateFrame(html: string): { hasScripts: boolean } {
  const { hasScripts, issues } = inspectFrame(html);
  const first = issues[0];
  if (first) throw new BoardError('frame_rejected', { line: first.line, reason: first.reason }, { issues });
  return { hasScripts };
}

const BLOCKS = /^(address|article|aside|blockquote|br|dd|div|dl|dt|figcaption|figure|footer|form|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|table|tr|ul|title|text|tspan|option|button)$/;

/**
 * The text of a frame as written in the file, also what it hides. The "see text" button shows this
 * same string, so an agent can never read more than a person sees with one click.
 */
export function frameText(html: string): string {
  let out = '';
  const read = (node: Tree.Node): void => {
    if (node.nodeName === '#text') {
      out += (node as Tree.TextNode).value.replace(/\s+/g, ' ');
      return;
    }
    if (node.nodeName === '#comment') out += `\n[${t('frame.text.comment')}: ${(node as Tree.CommentNode).data.trim()}]\n`;
    if ('tagName' in node) {
      if (node.tagName === 'script' || node.tagName === 'style') return;
      if (BLOCKS.test(node.tagName)) out += '\n';
      if (node.tagName === 'td' || node.tagName === 'th') out += ' ';
      for (const { name, value } of node.attrs) {
        if (READABLE_ATTRIBUTES.includes(name) && value.trim() && node.tagName !== 'meta') out += `[${name}: ${value.trim()}] `;
        if (node.tagName === 'meta' && name === 'content') out += `[meta: ${value.trim()}] `;
      }
    }
    if ('content' in node) read((node as Tree.Template).content);
    if ('childNodes' in node) node.childNodes.forEach(read);
    if ('tagName' in node && BLOCKS.test(node.tagName)) out += '\n';
  };
  read(parse(html));
  return visibleText(out.replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{2,}/g, '\n').trim());
}

export type FrameMode = 'rest' | 'run';
export type FrameTheme = 'light' | 'dark';

export const FRAME_CSP: Record<FrameMode, string> = {
  rest: "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:",
  run: "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:",
};

const THEMES: Record<FrameTheme, string> = {
  light: '--tb-bg:#ffffff;--tb-fg:#171a16;--tb-accent:#171a16;color-scheme:light',
  dark: '--tb-bg:#2a2d28;--tb-fg:#f1f2ee;--tb-accent:#f1f2ee;color-scheme:dark',
};
const HEIGHT_SCRIPT =
  "<script>new ResizeObserver(()=>parent.postMessage({type:'tb:height',height:document.documentElement.scrollHeight},'*')).observe(document.documentElement)</script>";

/** What is delivered: the stored file plus the board colors and, only when running, the height notice. */
export function dressFrame(html: string, mode: FrameMode, theme: FrameTheme): string {
  const extra = `<style>:root{${THEMES[theme]}}</style>${mode === 'run' ? HEIGHT_SCRIPT : ''}`;
  const doctype = /^\uFEFF?\s*<!doctype[^>]*>/i.exec(html)?.[0] ?? '';
  return `${doctype || '<!doctype html>'}${extra}${html.slice(doctype.length)}`;
}
