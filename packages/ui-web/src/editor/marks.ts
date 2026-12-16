import type { Editor } from '@milkdown/kit/core';
import { editorViewCtx } from '@milkdown/kit/core';
import type { Node } from '@milkdown/kit/prose/model';
import { Plugin, PluginKey, TextSelection } from '@milkdown/kit/prose/state';
import { Decoration, DecorationSet, type EditorView } from '@milkdown/kit/prose/view';
import { $prose, setMarkdown } from '@milkdown/kit/utils';
import { newId, parseMarkdown } from '@task-board/core';
import { EASE, GLOW, MS } from '@task-board/tokens';
import type { Nodes } from 'mdast';
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { align, runs } from '../diff.ts';
import { reduced } from '../motion.ts';
import { Clash, type ClashHooks, type Held } from './Clash.tsx';

/** What others did to an open text. It is drawn over the text and never lives inside it. */
interface Placed extends Held {
  from: number;
  to: number;
}
interface State {
  glow: DecorationSet;
  boxes: DecorationSet;
  clashes: Placed[];
  /** Start of each part that changed, for the dots. */
  dots: number[];
  who: string;
  flag: boolean;
  /** Where his caret was before something arrived. */
  keep: number;
}
type Change = Partial<State>;
const marks = new PluginKey<State>('marks');

/** One per paragraph, title, item, row or block of code: the same list in the text and in the editor. */
interface Leaf {
  from: number;
  to: number;
}
function leaves(doc: Node): Leaf[] {
  const list: Leaf[] = [];
  doc.descendants((node, pos) => {
    const row = node.type.name === 'table_row' || node.type.name === 'table_header_row';
    if (!node.isTextblock && !row && node.type.name !== 'hr') return true;
    if (node.type.name !== 'paragraph' || node.content.size) list.push({ from: pos, to: pos + node.nodeSize });
    return false;
  });
  return list;
}
function lines(body: string): { start: number; end: number }[] {
  const list: { start: number; end: number }[] = [];
  const visit = (node: Nodes) => {
    if (['paragraph', 'heading', 'code', 'tableRow', 'thematicBreak'].includes(node.type)) list.push({ start: node.position!.start.line - 1, end: node.position!.end.line });
    else if ('children' in node) for (const child of node.children) visit(child as Nodes);
  };
  visit(parseMarkdown(body));
  return list;
}

/** The lines of the text under a clash. */
function linesOf(doc: Node, body: string, clash: Placed): { start: number; end: number } | null {
  const [a, b] = [leaves(doc), lines(body)];
  if (a.length !== b.length) return null;
  const inside = b.filter((_, i) => a[i]!.from < clash.to && a[i]!.to > clash.from);
  return inside.length ? { start: inside[0]!.start, end: inside.at(-1)!.end } : null;
}

/** Where his part is now: by what it says, closest to where it was. */
function locate(doc: Node, body: string, held: Held): Placed {
  const text = body.split('\n');
  const mine = held.mine.split('\n');
  let start = -1;
  for (let i = 0; i + mine.length <= text.length; i++) if (mine.every((line, k) => text[i + k]!.trim() === line.trim()) && (start < 0 || Math.abs(i - held.line) < Math.abs(start - held.line))) start = i;
  if (start < 0) start = Math.min(held.line, text.length - 1);
  const [a, b] = [leaves(doc), lines(body)];
  const inside = a.length === b.length ? a.filter((_, i) => b[i]!.start < start + mine.length && b[i]!.end > start) : [];
  return { ...held, from: inside[0]?.from ?? doc.content.size, to: inside.at(-1)?.to ?? doc.content.size };
}

/** Under the paragraph, inside its item, or after the whole table. */
function under(doc: Node, to: number): number {
  const $to = doc.resolve(Math.min(to, doc.content.size));
  for (let depth = $to.depth; depth > 0; depth--) if ($to.node(depth).type.name === 'table') return $to.after(depth);
  return $to.pos;
}

const box = (hooks: ClashHooks) => (held: Placed, doc: Node) => {
  const dom = () => {
    const el = Object.assign(document.createElement('div'), { className: 'r3-clash', contentEditable: 'false' });
    const root = createRoot(el);
    root.render(createElement(Clash, { held, hooks }));
    Object.assign(el, { done: () => setTimeout(() => root.unmount()) });
    return el;
  };
  return Decoration.widget(under(doc, held.to), dom, { key: held.id, side: 1, ignoreSelection: true, stopEvent: () => true, destroy: (el) => (el as unknown as { done(): void }).done() });
};

export const marksPlugin = (hooks: ClashHooks) =>
  $prose(() => {
    const draw = box(hooks);
    return new Plugin<State>({
      key: marks,
      state: {
        init: () => ({ glow: DecorationSet.empty, boxes: DecorationSet.empty, clashes: [], dots: [], who: '', flag: false, keep: -1 }),
        apply(tr, state) {
          const change = tr.getMeta(marks) as Change | undefined;
          if (!tr.docChanged && !change) return state;
          const next = { ...state, ...change };
          if (tr.docChanged) {
            const { mapping } = tr;
            if (!change?.glow) next.glow = state.glow.map(mapping, tr.doc);
            if (!change?.dots) next.dots = state.dots.map((pos) => mapping.map(pos, 1));
            if (next.keep >= 0) next.keep = mapping.map(next.keep, -1);
            if (!change?.clashes && state.clashes.length) next.clashes = state.clashes.map((c) => ({ ...c, from: mapping.map(c.from, -1), to: mapping.map(c.to, 1) })).filter((c) => c.to - c.from > 2);
          }
          if (next.clashes !== state.clashes) next.boxes = DecorationSet.create(tr.doc, next.clashes.map((c) => draw(c, tr.doc)));
          return next;
        },
      },
      props: {
        decorations(state) {
          const { glow, boxes } = marks.getState(state)!;
          return glow === DecorationSet.empty ? boxes : glow.add(state.doc, boxes.find());
        },
      },
      view: (view) => overlay(view),
    });
  });

/** The dots beside each part and the name of who changed it. */
function overlay(view: EditorView) {
  const layer = Object.assign(document.createElement('div'), { className: 'r3-marks' });
  layer.ariaHidden = 'true';
  let last: State | undefined;
  const paint = () => {
    const state = marks.getState(view.state)!;
    const host = view.dom.parentElement;
    if (!host || (!state.dots.length && !layer.childNodes.length)) return;
    if (layer.parentElement !== host) host.append(layer);
    const o = host.getBoundingClientRect();
    const items: HTMLElement[] = [];
    let top = -99;
    for (const pos of state.dots) {
      const block = view.nodeDOM(Math.min(pos, view.state.doc.content.size));
      if (!(block instanceof HTMLElement)) continue;
      const b = block.getBoundingClientRect();
      const line = Math.min(b.height, Number.parseFloat(getComputedStyle(block).lineHeight) || 24);
      const y = b.top - o.top + line / 2;
      if (Math.abs(y - top) > 2) items.push(Object.assign(document.createElement('i'), { className: 'r3-dot', style: `top:${y}px` }));
      top = y;
    }
    const aside = document.querySelector('#project aside')?.getBoundingClientRect();
    if (state.flag && items[0] && (aside?.width ? aside.left : innerWidth) - o.right > 100) items.push(Object.assign(document.createElement('span'), { className: 'r3-flag', textContent: state.who, style: `left:${o.width + 12}px;margin-top:-9px;${items[0].getAttribute('style')}` }));
    const flag = layer.querySelector('.r3-flag');
    layer.replaceChildren(...items);
    const shown = layer.querySelector('.r3-flag');
    if (!flag && shown) shown.animate([{ opacity: 0 }, { opacity: 1 }], { duration: MS.short, easing: EASE.out });
  };
  const size = new ResizeObserver(paint);
  size.observe(view.dom);
  return {
    update(v: EditorView, before: { doc: Node }) {
      const state = marks.getState(v.state)!;
      if (state === last && before.doc === v.state.doc) return;
      last = state;
      paint();
    },
    destroy() {
      size.disconnect();
      layer.remove();
    },
  };
}

interface Part {
  pos: number;
  node: Node;
}
const parts = (doc: Node): Part[] => {
  const list: Part[] = [];
  doc.descendants((node, pos) => {
    if (node.isTextblock && (node.content.size || node.type.name !== 'paragraph')) list.push({ node, pos });
    return !node.isTextblock;
  });
  return list;
};
const textOf = (p: Part) => p.node.textBetween(0, p.node.content.size, undefined, '￼');
const keyOf = (doc: Node) => (p: Part) => {
  const { parent } = doc.resolve(p.pos);
  return JSON.stringify([p.node.toJSON(), parent.type.name === 'list_item' ? parent.attrs.checked : null]);
};

function changed(before: Node, after: Node): { glow: [number, number][]; dots: number[] } {
  const a = parts(before);
  const b = parts(after);
  const keys = new Map<Part, string>([...a.map((p) => [p, keyOf(before)(p)] as const), ...b.map((p) => [p, keyOf(after)(p)] as const)]);
  const glow: [number, number][] = [];
  const dots: number[] = [];
  let gone = false;
  for (const { a: x, b: y, same } of align(a, b, (p) => keys.get(p)!, textOf, (p, q) => p.node.type === q.node.type)) {
    if (gone && y) dots.push(y.pos);
    gone = !y;
    if (same || !y) continue;
    dots.push(y.pos);
    const start = y.pos + 1;
    const all: [number, number] = [start, start + y.node.content.size];
    if (!x) {
      glow.push(all);
      continue;
    }
    let at = start;
    const found = glow.length;
    const list = runs(textOf(x), textOf(y));
    for (const run of list) {
      if (run.kind === 'del') continue;
      if (run.kind === 'ins') glow.push([at, at + run.text.length]);
      at += run.text.length;
    }
    if (glow.length === found && list.every((run) => run.kind === 'same')) glow.push(all);
  }
  return { glow, dots: [...new Set(dots)] };
}

const viewOf = (editor: Editor): EditorView => editor.ctx.get(editorViewCtx);

/** Puts a text that others changed. His caret stays, with the empty line or the space he had just typed. */
export function receive(editor: Editor, body: string, news: { who: string; show: boolean; flag: boolean; clashes: Held[] }, read: () => string): void {
  const view = viewOf(editor);
  const held = heldIn(editor, read());
  const before = view.state.doc;
  const { $from, empty, from } = view.state.selection;
  const loose = view.hasFocus() && empty && $from.parent.type.name === 'paragraph';
  const line = loose && $from.depth === 1 && !$from.parent.content.size;
  const space = loose ? /\s+$/.exec($from.parent.textBetween(0, $from.parentOffset, undefined, '￼'))?.[0] : undefined;
  view.dispatch(view.state.tr.setMeta(marks, { keep: from }));
  editor.action(setMarkdown(body, { addToHistory: false }));
  const { state } = view;
  const keep = Math.min(marks.getState(state)!.keep, state.doc.content.size);
  const tr = state.tr.setMeta('addToHistory', false);
  const $keep = state.doc.resolve(keep);
  if (line && !($keep.parent.type.name === 'paragraph' && !$keep.parent.content.size)) {
    const at = $keep.depth ? $keep.after(1) : keep;
    tr.insert(at, state.schema.nodes.paragraph!.create());
    tr.setSelection(TextSelection.create(tr.doc, at + 1));
  } else if (space && $keep.parent.inlineContent && $keep.parentOffset === $keep.parent.content.size && !/\s$/.test($keep.parent.textContent)) {
    tr.insertText(space, keep);
    tr.setSelection(TextSelection.create(tr.doc, keep + space.length));
  }
  const { glow, dots } = news.show ? changed(before, tr.doc) : { glow: [], dots: [] };
  const id = newId();
  const paint = (doc: Node, list: [number, number][], out: boolean) => DecorationSet.create(doc, list.map(([x, y]) => Decoration.inline(x, y, { class: out ? 'r3-glow out' : 'r3-glow' }, { id })));
  const change: Change = { keep: -1, clashes: [...held, ...news.clashes].map((c) => locate(tr.doc, body, c)) };
  if (glow.length || dots.length) Object.assign(change, { glow: paint(tr.doc, glow, false), dots, who: news.who, flag: news.flag });
  view.dispatch(tr.setMeta(marks, change));
  if (!glow.length) return;
  const mine = () => marks.getState(view.state)!.glow.find(undefined, undefined, (spec) => spec.id === id);
  setTimeout(() => {
    if (view.isDestroyed || !mine().length) return;
    view.dispatch(view.state.tr.setMeta(marks, { flag: false, glow: paint(view.state.doc, mine().map((d) => [d.from, d.to]), true) }));
    setTimeout(() => !view.isDestroyed && mine().length && view.dispatch(view.state.tr.setMeta(marks, { glow: DecorationSet.empty })), reduced() ? 0 : MS.long);
  }, GLOW);
}

/** The open clashes with his part as it is now. */
export function heldIn(editor: Editor, body: string): Held[] {
  const { state } = viewOf(editor);
  return marks.getState(state)!.clashes.map(({ from, to, ...held }) => {
    const at = linesOf(state.doc, body, { ...held, from, to });
    return at ? { ...held, line: at.start, mine: body.split('\n').slice(at.start, at.end).join('\n') } : held;
  });
}

export function setHeld(editor: Editor, body: string, list: Held[]): void {
  const view = viewOf(editor);
  view.dispatch(view.state.tr.setMeta(marks, { clashes: list.map((c) => locate(view.state.doc, body, c)) }));
}

export function clearMarks(editor: Editor): void {
  const view = viewOf(editor);
  if (marks.getState(view.state)!.dots.length) view.dispatch(view.state.tr.setMeta(marks, { dots: [], flag: false, glow: DecorationSet.empty }));
}

const ITEM = /^\s*([-*+]|\d+[.)])\s|^\s*\|/;
/** The text with the other version in the place of his, or after it. */
export function solve(body: string, held: Held, keepBoth: boolean): string {
  const text = body.split('\n');
  const count = held.mine.split('\n').length;
  const theirs = held.theirs.split('\n');
  const tight = ITEM.test(held.mine) && ITEM.test(held.theirs);
  if (keepBoth) text.splice(held.line + count, 0, ...(tight ? [] : ['']), ...theirs);
  else text.splice(held.line, count, ...theirs);
  return text.join('\n');
}
