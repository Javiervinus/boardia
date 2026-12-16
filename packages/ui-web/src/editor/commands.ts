import { autoJoin, lift, setBlockType, wrapIn } from '@milkdown/kit/prose/commands';
import { Fragment, type Node, type Schema, Slice } from '@milkdown/kit/prose/model';
import { liftListItem, wrapInList } from '@milkdown/kit/prose/schema-list';
import { TextSelection, type Command, type EditorState } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';

export type Kind = 'p' | 'h2' | 'h3' | 'ul' | 'ol' | 'checks' | 'quote' | 'code';

const node = (schema: Schema, name: string) => schema.nodes[name]!;

/** What the line with the caret is. */
export function kindAt(state: EditorState): Kind {
  const { $from } = state.selection;
  for (let depth = $from.depth; depth > 0; depth--) {
    const at = $from.node(depth);
    if (at.type.name === 'heading') return at.attrs.level <= 2 ? 'h2' : 'h3';
    if (at.type.name === 'code_block') return 'code';
    if (at.type.name === 'list_item') return at.attrs.checked != null ? 'checks' : $from.node(depth - 1).type.name === 'ordered_list' ? 'ol' : 'ul';
    if (at.type.name === 'blockquote') return 'quote';
  }
  return 'p';
}

export const inside = (state: EditorState, ...names: string[]): boolean => {
  const { $from } = state.selection;
  for (let depth = $from.depth; depth > 0; depth--) if (names.includes($from.node(depth).type.name)) return true;
  return false;
};

/** Turns the selected lines into something else. They become plain text first, so any kind can become any other. */
export function turn(view: EditorView, kind: Kind): void {
  const { schema } = view.state;
  const apply = (command: Command) => command(view.state, view.dispatch, view);
  for (let i = 0; i < 12 && inside(view.state, 'list_item', 'blockquote'); i++)
    if (!(inside(view.state, 'list_item') && apply(liftListItem(node(schema, 'list_item')))) && !apply(lift)) break;
  apply(setBlockType(node(schema, 'paragraph')));
  if (kind === 'h2' || kind === 'h3') apply(setBlockType(node(schema, 'heading'), { level: Number(kind[1]) }));
  if (kind === 'code') apply(setBlockType(node(schema, 'code_block')));
  if (kind === 'quote') apply(wrapIn(node(schema, 'blockquote')));
  if (kind === 'ul' || kind === 'ol' || kind === 'checks') {
    const list = node(schema, kind === 'ol' ? 'ordered_list' : 'bullet_list');
    const { from, to } = view.state.selection;
    apply(
      autoJoin(
        (state, dispatch, v) =>
          wrapInList(list)(
            state,
            dispatch &&
              ((tr) => {
                if (kind === 'checks') tr.doc.nodesBetween(tr.mapping.map(from), tr.mapping.map(to), (n, pos) => void (n.type.name === 'list_item' && tr.setNodeAttribute(pos, 'checked', false)));
                dispatch(tr);
              }),
            v,
          ),
        (a, b) => a.type === b.type && (a.firstChild?.attrs.checked == null) === (b.firstChild?.attrs.checked == null),
      ),
    );
  }
}

/** Puts a block where the caret is: instead of an empty line, or after the one being written. */
export function insertBlock(view: EditorView, block: Node, caretInside = false): void {
  const { state } = view;
  const { $from } = state.selection;
  const depth = Math.min(1, $from.depth);
  const top = $from.node(depth);
  const start = $from.before(depth);
  const empty = top.type.name === 'paragraph' && top.content.size === 0;
  const at = empty ? start : $from.after(depth);
  const tr = empty ? state.tr.replaceWith(start, $from.after(depth), block) : state.tr.insert(at, block);
  const after = at + block.nodeSize;
  if (after >= tr.doc.content.size) tr.insert(after, node(state.schema, 'paragraph').create());
  view.dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(caretInside ? at + 1 : after), 1)).scrollIntoView());
  view.focus();
}

export function newTable(schema: Schema): Node {
  const cells = (name: string) => Array.from({ length: 3 }, () => node(schema, name).createAndFill()!);
  return node(schema, 'table').create(null, [node(schema, 'table_header_row').create(null, cells('table_header')), ...[1, 2].map(() => node(schema, 'table_row').create(null, cells('table_cell')))]);
}

/** Pasted content keeps its shape and loses what a text of the board cannot have: pictures from other sites and strange links. */
export function cleanSlice(slice: Slice, text: (value: string) => string): Slice {
  const clean = (fragment: Fragment): Fragment => {
    const kept: Node[] = [];
    fragment.forEach((child) => {
      if (child.type.name === 'image' && !String(child.attrs.src).startsWith('attachment:')) return;
      if (child.type.name === 'html') return;
      if (child.isText) {
        const value = text(child.text!);
        if (!value) return;
        const marks = child.marks.filter((mark) => mark.type.name !== 'link' || /^(https?:|mailto:|attachment:)/i.test(String(mark.attrs.href)));
        kept.push(child.type.schema.text(value, marks));
        return;
      }
      kept.push(child.type.name === 'image' ? child.type.create({ ...child.attrs, title: '' }) : child.copy(clean(child.content)));
    });
    return Fragment.from(kept);
  };
  return new Slice(clean(slice.content), slice.openStart, slice.openEnd);
}
