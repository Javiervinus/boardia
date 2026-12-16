import { defaultValueCtx, Editor, editorViewOptionsCtx, parserCtx, preserveSourceCtx, remarkStringifyOptionsCtx, rootCtx } from '@milkdown/kit/core';
import { clipboard } from '@milkdown/kit/plugin/clipboard';
import { history } from '@milkdown/kit/plugin/history';
import { commonmark, imageSchema, linkSchema, listItemSchema, remarkPreserveEmptyLinePlugin, syncHeadingIdPlugin } from '@milkdown/kit/preset/commonmark';
import { gfm, remarkGFMPlugin, tableSchema, taskCheckboxPlugin } from '@milkdown/kit/preset/gfm';
import { redo, undo } from '@milkdown/kit/prose/history';
import { Slice, type Node } from '@milkdown/kit/prose/model';
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from '@milkdown/kit/prose/state';
import { addColumnAfter, addRowAfter, deleteColumn, deleteRow, deleteTable, TableMap } from '@milkdown/kit/prose/tables';
import { Decoration, DecorationSet, type EditorView, type NodeView } from '@milkdown/kit/prose/view';
import { $prose, $view, getMarkdown, setMarkdown } from '@milkdown/kit/utils';
import type { MilkdownPlugin } from '@milkdown/kit/ctx';
import { MARKDOWN_GFM, MARKDOWN_STRINGIFY, hiddenCharacter, unifyText, type Attachment } from '@task-board/core';
import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { attachmentId, fileLink } from '../files.ts';
import { platform } from '../platform/index.ts';
import { s } from '../strings/index.ts';
import { startUpload, uploaded, uploadOf } from '../uploads.ts';
import type { ClashHooks } from './Clash.tsx';
import { cleanSlice, inside } from './commands.ts';
import { marksPlugin } from './marks.ts';
import { Media, openCard } from './Media.tsx';

export interface EditorHooks {
  /** The text changed by hand. */
  changed(): void;
  /** Anything moved: the caret, the text or the focus. */
  moved(view: EditorView): void;
  key(view: EditorView, event: KeyboardEvent): boolean;
  /** Where its files go. */
  space: string | undefined;
  /** It is sent, not saved while he writes. */
  note: boolean;
  insertMenu(view: EditorView): void;
  tableMenu(at: DOMRect, items: { name: string; run: () => void }[]): void;
  hintEverywhere: boolean;
  /** What an empty text says until it gets the focus. */
  hint?: string | undefined;
  clash: ClashHooks;
}

const SVG = (path: string) => `<svg class="i" viewBox="0 0 16 16" aria-hidden="true"><path d="${path}"/></svg>`;

/** Text that comes from outside without characters that draw nothing. */
export function withoutHidden(value: string): string {
  let text = unifyText(value).toWellFormed();
  for (let found = hiddenCharacter(text); found; found = hiddenCharacter(text)) {
    const char = String.fromCodePoint(text.codePointAt(found.index)!);
    const next = text.slice(0, found.index) + text.slice(found.index + char.length);
    if (next.length === text.length) break;
    text = next;
  }
  return text;
}

/** Draws one file of the text. What this device has at hand is there in the same frame. */
function mediaBox() {
  const dom = document.createElement('span');
  dom.className = 'm-node';
  dom.contentEditable = 'false';
  const root = createRoot(dom);
  return {
    dom,
    draw(props: Parameters<typeof Media>[0]) {
      const put = () => root.render(createElement(Media, props));
      if (uploadOf(props.id)) flushSync(put);
      else put();
    },
    destroy: () => void setTimeout(() => root.unmount()),
  };
}
const isControl = (event: Event) => event.type !== 'dragstart' && !!(event.target as HTMLElement).closest?.('button, input');

const mediaView = $view(imageSchema.node, () => (node, view, getPos, decorations): NodeView => {
  const { dom, draw, destroy } = mediaBox();
  const small = (list: readonly Decoration[]) => list.some((d) => d.spec.chip);
  let chip = small(decorations);
  const remove = () => {
    const pos = getPos();
    if (pos === undefined) return;
    view.dispatch(view.state.tr.delete(pos, pos + 1));
    view.focus();
  };
  const caption = (text: string) => view.dispatch(view.state.tr.setNodeMarkup(getPos()!, null, { ...node.attrs, alt: withoutHidden(text) }));
  const show = () => draw({ id: attachmentId(node.attrs.src), alt: node.attrs.alt, chip, ...(view.editable && { onRemove: remove, onCaption: caption }) });
  show();
  return {
    dom,
    update(next, around) {
      if (next.type !== node.type) return false;
      const same = next.attrs.src === node.attrs.src && next.attrs.alt === node.attrs.alt && small(around) === chip;
      node = next;
      chip = small(around);
      if (!same) show();
      return true;
    },
    selectNode: () => dom.classList.add('picked'),
    deselectNode: () => dom.classList.remove('picked'),
    stopEvent: isControl,
    ignoreMutation: () => true,
    destroy,
  };
});

const tableView = (hooks: EditorHooks) =>
  $view(tableSchema.node, () => (node, view, getPos): NodeView => {
    const dom = Object.assign(document.createElement('div'), { className: 'tb' });
    const table = document.createElement('table');
    const contentDOM = document.createElement('tbody');
    table.append(contentDOM);
    dom.append(table);
    /** The caret goes to a cell of this table, so the table commands know where to work. */
    const enter = (last: 'row' | 'column') => {
      const start = getPos()! + 1;
      const map = TableMap.get(view.state.doc.nodeAt(getPos()!)!);
      const cell = last === 'row' ? map.map[(map.height - 1) * map.width]! : map.map[map.width - 1]!;
      view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(start + cell + 1))));
    };
    const here = () => {
      const { from } = view.state.selection;
      const pos = getPos()!;
      return from > pos && from < pos + view.state.doc.nodeAt(pos)!.nodeSize;
    };
    const button = (className: string, label: string, path: string, run: (at: DOMRect) => void) => {
      const b = Object.assign(document.createElement('button'), { className: `t-ui ${className}`, type: 'button', tabIndex: -1, title: label, innerHTML: SVG(path), contentEditable: 'false' });
      b.setAttribute('aria-label', label);
      b.onmousedown = (event) => event.preventDefault();
      b.onclick = () => run(b.getBoundingClientRect());
      dom.append(b);
    };
    if (view.editable) {
      const plus = 'M8 3v10M3 8h10';
      button('t-col', s.editor.addColumn, plus, () => {
        enter('column');
        addColumnAfter(view.state, view.dispatch);
        enter('column');
        view.focus();
      });
      button('t-row', s.editor.addRow, plus, () => {
        enter('row');
        addRowAfter(view.state, view.dispatch);
        enter('row');
        view.focus();
      });
      button('t-more', s.editor.tableOptions, 'M4 8h.01M8 8h.01M12 8h.01', (at) => {
        const command = (run: typeof deleteRow) => () => {
          if (!here()) enter('row');
          run(view.state, view.dispatch);
          view.focus();
        };
        const size = TableMap.get(view.state.doc.nodeAt(getPos()!)!);
        const inHeader = inside(view.state, 'table_header_row');
        hooks.tableMenu(at, [
          ...(here() && !inHeader && size.height > 2 ? [{ name: s.editor.dropRow, run: command(deleteRow) }] : []),
          ...(here() && size.width > 1 ? [{ name: s.editor.dropColumn, run: command(deleteColumn) }] : []),
          { name: s.editor.dropTable, run: command(deleteTable) },
        ]);
      });
    }
    return {
      dom,
      contentDOM,
      update: (next) => next.type === node.type,
      stopEvent: (event) => !!(event.target as HTMLElement).closest?.('.t-ui'),
      ignoreMutation: (change) => change.type !== 'selection' && !contentDOM.contains(change.target),
    };
  });

const uploads = new PluginKey<DecorationSet>('uploads');

/** Where a file goes. It gets a line of its own, except in the middle of a sentence, in a list or in a table. `next`: the line at `pos` is already taken. */
function spot(tr: Transaction, pos: number, next = false): number {
  const $pos = tr.doc.resolve(Math.min(pos, tr.doc.content.size));
  const line = (at: number) => {
    tr.insert(at, tr.doc.type.schema.nodes.paragraph!.create());
    return at + 1;
  };
  const { parent, depth } = $pos;
  if (!parent.inlineContent) return line(depth ? $pos.after(1) : $pos.pos);
  if (parent.type.spec.code) return line($pos.after(1));
  if (!OWN_LINE.has($pos.node(-1).type.name)) return $pos.pos;
  const empty = parent.type.name === 'paragraph' && !parent.content.size;
  if (empty && !next) return $pos.pos;
  return $pos.pos === $pos.end() ? line($pos.after()) : $pos.pos === $pos.start() ? line($pos.before()) : $pos.pos;
}
const OWN_LINE = new Set(['doc', 'blockquote']);

const fileNode = ({ schema }: EditorState, { id, kind, name, alt }: Pick<Attachment, 'id' | 'kind' | 'name' | 'alt'>, pending = false) => {
  const src = `attachment:${id}`;
  return kind === 'file' && !pending ? schema.text(name, [schema.marks.link!.create({ href: src })]) : schema.nodes.image!.create({ src, alt });
};

/** Puts a file in its place, with a space when it follows a word. Returns where it ends. */
function put(tr: Transaction, pos: number, node: Node): number {
  const before = tr.doc.resolve(pos).nodeBefore;
  const list = before?.isText && !/\s$/.test(before.text!) ? [tr.doc.type.schema.text(' '), node] : [node];
  tr.insert(pos, list);
  return pos + list.reduce((size, one) => size + one.nodeSize, 0);
}

/** Files are seen at once where they were left. A note carries them while they go up; a document gets each one when it is up, so it never saves something that is not there. */
export function placeUploads(view: EditorView, ids: string[], note: boolean, drop?: number): void {
  const tr = view.state.tr;
  let at = drop ?? tr.selection.from;
  const here = drop === undefined;
  const add: { id: string; pos: number }[] = [];
  for (const id of ids) {
    const pos = spot(tr, at, add.length > 0);
    at = note ? put(tr, pos, fileNode(view.state, { ...uploadOf(id)!, alt: '' }, true)) : pos;
    if (!note) add.push({ id, pos });
  }
  // Attached where he writes, the next line is ready for him. Dropped elsewhere, his caret stays where it was.
  const $at = tr.doc.resolve(at);
  if (here && OWN_LINE.has($at.node(-1).type.name) && $at.pos === $at.end() && tr.selection.from <= $at.pos) {
    const after = $at.after();
    const next = tr.doc.resolve(after).nodeAfter;
    if (next?.type.name !== 'paragraph' || next.content.size) tr.insert(after, tr.doc.type.schema.nodes.paragraph!.create());
    tr.setSelection(TextSelection.create(tr.doc, after + 1));
  }
  view.dispatch(tr.setMeta(uploads, { add }).setMeta('addToHistory', note).scrollIntoView());
  for (const { id } of add) void uploaded(id).then((done) => land(view, id, done));
}

async function land(view: EditorView, id: string, done: Attachment | null): Promise<void> {
  while (!view.isDestroyed && view.composing) await new Promise((ok) => setTimeout(ok, 150));
  const place = !view.isDestroyed && pendingIn(view.state).find((d) => d.spec.id === id);
  if (!place) return;
  const tr = view.state.tr.setMeta(uploads, { remove: id });
  if (done) put(tr, spot(tr, place.from), fileNode(view.state, done));
  view.dispatch(tr);
}

const pendingIn = (state: EditorState, from?: number, to?: number): Decoration[] => uploads.getState(state)!.find(from, to);
/** What is still on its way in a document. */
export const uploadsIn = (state: EditorState): string[] => pendingIn(state).map((d) => d.spec.id as string);

export function addFiles(view: EditorView, files: File[], { space, note }: Pick<EditorHooks, 'space' | 'note'>, at?: number): void {
  if (!space || !files.length) return;
  placeUploads(view, files.map((file) => startUpload(file, space, s.media.photo)), note, at);
  view.focus();
}

const pendingWidget = (id: string, pos: number) => {
  let box: ReturnType<typeof mediaBox>;
  const build = () => {
    box = mediaBox();
    box.draw({ id, alt: '', onRemove: () => {} });
    return box.dom;
  };
  return Decoration.widget(pos, build, { id, key: id, side: 1, stopEvent: isControl, ignoreSelection: true, destroy: () => box.destroy() });
};

/** A picture that shares its line with text, or that is in a list or a table, is drawn small. */
const chips = new WeakMap<Node, Decoration[]>();
function chipsOf(doc: Node): Decoration[] {
  const known = chips.get(doc);
  if (known) return known;
  const list: Decoration[] = [];
  doc.descendants((block, pos, parent) => {
    if (!block.isTextblock) return true;
    const own = block.type.name === 'paragraph' && OWN_LINE.has(parent!.type.name);
    let text = !own;
    let line: number[] = [];
    const close = () => {
      if (text) for (const at of line) list.push(Decoration.node(at, at + 1, {}, { chip: true }));
      line = [];
      text = !own;
    };
    block.forEach((node, offset) => {
      if (node.type.name === 'hardbreak') close();
      else if (node.type.name === 'image') line.push(pos + 1 + offset);
      else if (!node.isText || node.text!.trim()) text = true;
    });
    close();
    return false;
  });
  chips.set(doc, list);
  return list;
}

const behaviour = (hooks: EditorHooks) =>
  $prose((ctx) => {
    let focused = false;
    const refresh = (view: EditorView, on: boolean) => {
      focused = on;
      if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta('focus', on));
    };
    return new Plugin({
      key: uploads,
      state: {
        init: () => DecorationSet.empty,
        apply(tr, last) {
          const lost: string[] = [];
          let set = last.map(tr.mapping, tr.doc, { onRemove: (spec) => void lost.push(spec.id) });
          const { add = [], remove } = (tr.getMeta(uploads) ?? {}) as { add?: { id: string; pos: number }[]; remove?: string };
          // Writing over its place does not stop a file: only its own button does.
          const back = lost.map((id) => ({ id, pos: tr.mapping.map(last.find(undefined, undefined, (spec) => spec.id === id)[0]!.from) }));
          if (add.length || back.length) set = set.add(tr.doc, [...back, ...add].map(({ id, pos }) => pendingWidget(id, pos)));
          return remove ? set.remove(set.find(undefined, undefined, (spec) => spec.id === remove)) : set;
        },
      },
      view: () => ({
        update(view, last) {
          if (!last.doc.eq(view.state.doc)) hooks.changed();
          hooks.moved(view);
        },
      }),
      props: {
        attributes: { class: 'ed rich', role: 'textbox', 'aria-multiline': 'true', spellcheck: 'false' },
        decorations(state) {
          const { selection, doc } = state;
          const marks = uploads.getState(state)!.add(doc, [...chipsOf(doc)]);
          const { $from, empty } = selection;
          const all = doc.childCount === 1 && doc.firstChild!.type.name === 'paragraph' && doc.firstChild!.content.size === 0 && !pendingIn(state).length;
          const line = focused && empty && $from.depth === 1 && $from.parent.type.name === 'paragraph' && $from.parent.content.size === 0 && !pendingIn(state, $from.pos, $from.pos).length;
          if (!all && !(line && hooks.hintEverywhere)) return marks;
          if (all && !focused && hooks.hint) {
            const idle = () => Object.assign(document.createElement('span'), { className: 'ln', contentEditable: 'false', textContent: hooks.hint });
            return marks.add(doc, [Decoration.widget(1, idle, { key: 'idle', side: 1, ignoreSelection: true })]);
          }
          const hint = (view: EditorView) => {
            const box = Object.assign(document.createElement('span'), { className: 'ln', contentEditable: 'false' });
            box.append(Object.assign(document.createElement('span'), { textContent: all ? s.editor.hintAll : s.editor.hintLine }));
            const b = Object.assign(document.createElement('button'), { type: 'button', tabIndex: -1, title: s.editor.insertTitle, textContent: '/' });
            b.setAttribute('aria-label', s.editor.insert);
            b.onmousedown = (event) => event.preventDefault();
            b.onclick = () => hooks.insertMenu(view);
            box.append(b);
            return box;
          };
          return marks.add(doc, [Decoration.widget(all ? 1 : $from.pos, hint, { key: all ? 'all' : 'line', side: 1, ignoreSelection: true, stopEvent: () => true })]);
        },
        transformPasted: (slice) => cleanSlice(slice, withoutHidden),
        handleKeyDown: (view, event) => hooks.key(view, event),
        handlePaste(view, event) {
          const data = event.clipboardData;
          if (!data) return false;
          const text = data.getData('text/plain');
          if (data.files.length && !text.trim()) {
            addFiles(view, [...data.files], hooks);
            return true;
          }
          if (data.getData('text/html') || inside(view.state, 'code_block')) return false;
          if (!text) {
            // Some systems do not give the picture to the page: the app asks for it.
            void platform.readClipboardImage().then((file) => file && addFiles(view, [file], hooks));
            return true;
          }
          const clean = withoutHidden(text);
          const url = clean.trim();
          const { state } = view;
          if (/^https?:\/\/\S+$/.test(url)) {
            const link = state.schema.marks.link!.create({ href: url });
            view.dispatch(state.selection.empty ? state.tr.replaceSelectionWith(state.schema.text(url, [link]), false) : state.tr.addMark(state.selection.from, state.selection.to, link));
            return true;
          }
          // What an agent wrote arrives with its format, never with the symbols.
          const parsed = ctx.get(parserCtx)(clean);
          if (!parsed) return false;
          view.dispatch(state.tr.replaceSelection(cleanSlice(Slice.maxOpen(parsed.content), withoutHidden)).scrollIntoView());
          return true;
        },
        handleDrop(view, event) {
          const files = [...((event as DragEvent).dataTransfer?.files ?? [])];
          if (!files.length) return false;
          event.preventDefault();
          view.dom.classList.remove('over');
          const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
          addFiles(view, files, hooks, at?.pos);
          return true;
        },
        handleDOMEvents: {
          focus: (view) => (refresh(view, true), false),
          blur: (view) => (refresh(view, false), false),
          click: (view, event) => {
            const link = (event.target as HTMLElement).closest?.('a');
            if (!link) return false;
            event.preventDefault();
            const file = attachmentId(link.getAttribute('href') ?? '');
            // Selecting its text with the mouse also ends in a click.
            if (file && view.state.selection.empty) void fileLink(file).then((known) => openCard(known.file, link), () => {});
            else if (!file && (event.metaKey || event.ctrlKey)) platform.openExternal(link.href);
            return false;
          },
          dragover: (view, event) => {
            if (event.dataTransfer?.types.includes('Files')) {
              event.preventDefault();
              view.dom.classList.add('over');
            }
            return false;
          },
          dragleave: (view, event) => {
            if (!view.dom.contains(event.relatedTarget as HTMLElement | null)) view.dom.classList.remove('over');
            return false;
          },
          // The menu bar of the Mac takes ⌘Z and sends it back this way.
          beforeinput: (view, event) => {
            if (event.inputType !== 'historyUndo' && event.inputType !== 'historyRedo') return false;
            event.preventDefault();
            (event.inputType === 'historyUndo' ? undo : redo)(view.state, view.dispatch);
            return true;
          },
        },
      },
    });
  });

/** A list made by hand is tight, like the ones people write. */
const tightItems = listItemSchema.extendSchema((prev) => (ctx) => {
  const base = prev(ctx);
  return { ...base, attrs: { ...base.attrs, spread: { default: false, validate: 'boolean' } } };
});

/** A link to a file keeps its address, so a click opens its card. */
const fileLinks = linkSchema.extendSchema((prev) => (ctx) => {
  const base = prev(ctx);
  return { ...base, toDOM: (mark, inline) => (attachmentId(mark.attrs.href) ? ['a', { href: mark.attrs.href }] : base.toDOM!(mark, inline)) };
});

/** Only the shapes of the board's dialect, written with the same options as the server. */
const without = (...parts: (MilkdownPlugin | MilkdownPlugin[])[]) => {
  const gone = new Set(parts.flat());
  return (plugin: MilkdownPlugin) => !gone.has(plugin);
};

export async function buildEditor(root: HTMLElement, value: string, editable: () => boolean, label: string, hooks: EditorHooks): Promise<Editor> {
  return Editor.make()
    .config((ctx) => {
      ctx.set(rootCtx, root);
      ctx.set(defaultValueCtx, value);
      ctx.set(preserveSourceCtx, true);
      ctx.update(remarkStringifyOptionsCtx, (prev) => ({ ...prev, ...MARKDOWN_STRINGIFY }));
      ctx.set(remarkGFMPlugin.options.key, MARKDOWN_GFM);
      ctx.update(editorViewOptionsCtx, (prev) => ({ ...prev, editable, attributes: { 'aria-label': label } }));
    })
    .use(behaviour(hooks))
    .use(marksPlugin(hooks.clash))
    .use(commonmark.filter(without(remarkPreserveEmptyLinePlugin, syncHeadingIdPlugin)))
    .use(tightItems)
    .use(fileLinks)
    .use(gfm)
    .use(taskCheckboxPlugin)
    .use(history)
    .use(clipboard)
    .use(mediaView)
    .use(tableView(hooks))
    .create();
}

export const readEditor = (editor: Editor): string => editor.action(getMarkdown()).replace(/\n+$/, '');
export const writeEditor = (editor: Editor, value: string, his = false): void => void editor.action(setMarkdown(value, { addToHistory: his }));
