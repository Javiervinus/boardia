import type { Editor } from '@milkdown/kit/core';
import { editorViewCtx } from '@milkdown/kit/core';
import { toggleMark } from '@milkdown/kit/prose/commands';
import { redo, undo } from '@milkdown/kit/prose/history';
import type { EditorState } from '@milkdown/kit/prose/state';
import { TextSelection } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import { canonicalMarkdown, mergeKeeping } from '@task-board/core';
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../icons.tsx';
import { showMenu } from '../menu.ts';
import { s } from '../strings/index.ts';
import { toast } from '../sync.ts';
import type { Choice, Held } from './Clash.tsx';
import { inside, insertBlock, kindAt, newTable, turn, type Kind } from './commands.ts';
import { MarkdownView } from './MarkdownView.tsx';
import { clearMarks, heldIn, receive, setHeld, solve } from './marks.ts';
import { addFiles, buildEditor, placeUploads, readEditor, uploadsIn, withoutHidden, writeEditor, type EditorHooks } from './setup.ts';

export interface EditorHandle {
  focus(atEnd?: boolean): void;
  read(): string;
  /** Replaces everything, for example after sending a comment. */
  reset(value: string): void;
  addFiles(files: File[]): void;
  /** He is in the middle of an accent or a word of the input method. */
  composing(): boolean;
  /** What others wrote, already joined with his. False if there is no editor to show it yet. */
  receive(body: string, news: { who: string; show: boolean; flag: boolean; clashes: Held[] }): boolean;
  clearMarks(): void;
}

interface Props {
  value: string;
  label: string;
  hint?: string | undefined;
  /** The text as it must be saved. It does not arrive when nothing was touched. */
  onChange(value: string): void;
  /** Where its files go. */
  space?: string | undefined;
  /** It is sent, not saved while he writes: its files travel with it. */
  note?: boolean;
  /** Files that were still on their way when this text was closed, and what is left when it closes again. */
  files?: (() => string[]) | undefined;
  onFiles?: ((left: string[]) => void) | undefined;
  onError(error: unknown): void;
  /** Keys the place wants first, such as Enter to send a comment. */
  onKey?: ((event: KeyboardEvent) => boolean) | undefined;
  onFocus?: ((on: boolean) => void) | undefined;
  readOnly?: boolean;
  variant?: 'page' | 'compact';
  /** Paragraphs that two wrote at once, still without an answer. */
  clashes?: Held[] | undefined;
  onClashes?: ((left: Held[]) => void) | undefined;
  /** The editor would change this text just by opening it: it is only read here. */
  guard?: ((body: React.ReactNode) => React.ReactNode) | undefined;
  ref?: Ref<EditorHandle>;
}

type SlashId = keyof typeof s.editor.slash;
interface Slash {
  from: number;
  items: SlashId[];
  index: number;
  x: number;
  top: number;
  bottom: number;
}
interface Bar {
  x: number;
  top: number;
  bottom: number;
  kind: Kind;
  marks: string[];
}

const KINDS: Kind[] = ['p', 'h2', 'h3', 'ul', 'ol', 'checks', 'quote', 'code'];
const MARKS = { strong: 'b', emphasis: 'i', strike_through: 'x', inlineCode: 'e' } as const;
const plain = (text: string) => text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const matching = (query: string) => (Object.keys(s.editor.slash) as SlashId[]).filter((id) => plain(s.editor.slash[id].join(' ')).split(' ').some((word) => word.startsWith(plain(query))) || plain(s.editor.slash[id][0]!).includes(plain(query)));
const mark = (state: EditorState, name: string) => state.schema.marks[name]!;
const active = (state: EditorState) => Object.keys(state.schema.marks).filter((name) => state.doc.rangeHasMark(state.selection.from, state.selection.to, mark(state, name)));

/** The text being written, with its "/" menu and its format bar. Symbols never appear while writing. */
export function MarkdownEditor({ value, label, hint, onChange, space, note = false, files, onFiles, onError, onKey, onFocus, readOnly = false, variant = 'page', clashes, onClashes, guard, ref }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<Editor | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const known = useRef(value);
  const waitingFocus = useRef<boolean | null>(null);
  const [ready, setReady] = useState(false);
  const [unsafe, setUnsafe] = useState(false);
  const [slash, setSlashState] = useState<Slash | null>(null);
  const [bar, setBar] = useState<Bar | null>(null);
  const [linking, setLinking] = useState(false);
  const slashNow = useRef<Slash | null>(null);
  const dismissed = useRef(-1);
  const pointer = useRef(false);
  const lossy = useRef(false);
  const props = useRef({ value, onChange, space, onFiles, onError, onKey, onFocus, onClashes, readOnly, linking });
  props.current = { value, onChange, space, onFiles, onError, onKey, onFocus, onClashes, readOnly, linking };
  const setSlash = (next: Slash | null) => {
    slashNow.current = next;
    setSlashState(next);
  };
  const view = () => editor.current!.ctx.get(editorViewCtx);

  const pick = (id: SlashId) => {
    const v = view();
    const open = slashNow.current;
    setSlash(null);
    if (open && open.from < v.state.selection.from) v.dispatch(v.state.tr.delete(open.from, v.state.selection.from));
    if (id === 'file') picker.current!.click();
    else if (id === 'table') insertBlock(v, newTable(v.state.schema), true);
    else if (id === 'rule') insertBlock(v, v.state.schema.nodes.hr!.create());
    else turn(v, id);
    v.focus();
  };

  const link = (href: string) => {
    const v = view();
    const { from, to } = v.state.selection;
    const type = mark(v.state, 'link');
    const url = withoutHidden(href).trim();
    const tr = v.state.tr.removeMark(from, to, type);
    if (url) tr.addMark(from, to, type.create({ href: /^(https?:|mailto:|attachment:)/i.test(url) ? url : `https://${url}` }));
    v.dispatch(tr);
    setLinking(false);
    v.focus();
  };

  /** Menus and bar follow the caret. */
  const follow = (v: EditorView) => {
    const { state } = v;
    const { selection } = state;
    const { $from } = selection;
    const before = $from.parent.isTextblock ? $from.parent.textBetween(0, $from.parentOffset, undefined, '￼') : '';
    const typed = selection.empty && v.hasFocus() && !inside(state, 'code_block', 'table') ? /(?:^|\s)\/([^\s/]*)$/.exec(before) : null;
    if (typed) {
      const from = $from.pos - typed[1]!.length - 1;
      const items = matching(typed[1]!);
      if (items.length && dismissed.current !== from) {
        const at = v.coordsAtPos(from);
        const last = slashNow.current;
        setSlash({ from, items, index: last?.items.join() === items.join() ? last.index : 0, x: at.left, top: at.top, bottom: at.bottom });
      } else if (slashNow.current) setSlash(null);
    } else {
      dismissed.current = -1;
      if (slashNow.current) setSlash(null);
    }
    const range = selection instanceof TextSelection && !selection.empty && !pointer.current && (v.hasFocus() || props.current.linking) && v.editable && !inside(state, 'code_block');
    if (!range) {
      setBar(null);
      setLinking(false);
      return;
    }
    const a = v.coordsAtPos(selection.from);
    const b = v.coordsAtPos(selection.to, -1);
    setBar({ x: a.top === b.top ? (a.left + b.right) / 2 : (a.left + v.dom.getBoundingClientRect().right) / 2, top: a.top, bottom: b.bottom, kind: kindAt(state), marks: active(state) });
  };

  const key = (v: EditorView, event: KeyboardEvent): boolean => {
    const open = slashNow.current;
    if (open) {
      const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
      if (step) setSlash({ ...open, index: (open.index + step + open.items.length) % open.items.length });
      else if (event.key === 'Enter' || event.key === 'Tab') pick(open.items[open.index]!);
      else if (event.key === 'Escape') {
        dismissed.current = open.from;
        setSlash(null);
        event.stopPropagation();
      } else return false;
      event.preventDefault();
      return true;
    }
    if (event.isComposing) return false;
    if (event.key === 'Escape') {
      if (!v.state.selection.empty) {
        v.dispatch(v.state.tr.setSelection(TextSelection.near(v.state.selection.$to)));
        event.stopPropagation();
        return true;
      }
      v.dom.blur();
      event.stopPropagation();
      return true;
    }
    if (props.current.onKey?.(event)) return true;
    if (!(event.metaKey || event.ctrlKey) || event.altKey) return false;
    const letter = event.key.toLowerCase();
    const run = (done: unknown) => {
      event.preventDefault();
      event.stopPropagation();
      return !!done || true;
    };
    if (letter === 'z') return run((event.shiftKey ? redo : undo)(v.state, v.dispatch));
    if (letter === 'y') return run(redo(v.state, v.dispatch));
    if (letter === 'k' && !v.state.selection.empty) return run(setLinking(true));
    const named = Object.entries(MARKS).find(([, k]) => k === letter && (k === 'x') === event.shiftKey);
    return named ? run(toggleMark(mark(v.state, named[0]))(v.state, v.dispatch)) : false;
  };

  /** What he decides about a paragraph written by two. It can always be undone. */
  const choose = (id: string, choice: Choice) => {
    const e = editor.current;
    if (!e) return;
    const before = readEditor(e);
    const held = heldIn(e, before);
    const one = held.find((c) => c.id === id);
    if (!one) return;
    const after = choice === 'mine' ? before : canonical(solve(before, one, choice === 'both'));
    const rest = held.filter((c) => c.id !== id);
    if (after !== before) writeEditor(e, after, true);
    setHeld(e, after, rest);
    view().focus();
    toast(s.clash[choice === 'theirs' ? 'kept' : choice === 'both' ? 'keptBoth' : 'keptMine'](one.who), s.app.undo, () => {
      const now = editor.current;
      if (!now) return;
      const text = readEditor(now);
      const back = canonical(mergeKeeping(after, text, before).body);
      const others = heldIn(now, text);
      if (back !== text) writeEditor(now, back, true);
      setHeld(now, back, [...others, one]);
    });
  };

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    let made: Editor | null = null;
    const hooks: EditorHooks = {
      changed() {
        clearTimeout(timer);
        timer = setTimeout(hand, 180);
      },
      moved: (v) => follow(v),
      key,
      get space() {
        return props.current.space;
      },
      note,
      insertMenu(v) {
        v.focus();
        v.dispatch(v.state.tr.insertText('/'));
      },
      tableMenu: (at, items) => void showMenu(at, items),
      hintEverywhere: variant === 'page',
      hint,
      clash: { choose, shown: new Set() },
    };
    const hand = () => {
      if (!made || lossy.current || props.current.readOnly) return;
      const next = readEditor(made);
      if (next === known.current) return;
      try {
        const body = canonicalMarkdown(next).body;
        known.current = next;
        props.current.onChange(body);
      } catch (error) {
        props.current.onError(error);
      }
    };
    const point = (event: PointerEvent) => {
      const into = !(event.target as HTMLElement).closest?.('.fmt, .slash, .menu');
      pointer.current = event.type === 'pointerdown' && into;
      if (event.type === 'pointerdown' && into && slashNow.current) setSlash(null);
      if (event.type === 'pointerup') setTimeout(() => alive && made && follow(made.ctx.get(editorViewCtx)));
    };
    const scroll = () => made && (slashNow.current || document.querySelector('.fmt')) && follow(made.ctx.get(editorViewCtx));
    document.addEventListener('pointerdown', point, true);
    document.addEventListener('pointerup', point, true);
    document.addEventListener('scroll', scroll, true);
    void buildEditor(host.current!, known.current, () => !props.current.readOnly, label, hooks).then((e) => {
      if (!alive) return void e.destroy();
      made = editor.current = e;
      const safe = readEditor(e).trim() === known.current.trim() && saves(known.current);
      if (!safe) {
        lossy.current = true;
        return setUnsafe(true);
      }
      if (clashes?.length) {
        hooks.clash.shown = new Set(clashes.map((c) => c.id));
        setHeld(e, known.current, clashes);
      }
      const v = e.ctx.get(editorViewCtx);
      const left = files?.() ?? [];
      if (left.length) placeUploads(v, left, false, v.state.doc.content.size);
      v.dom.addEventListener('focus', () => props.current.onFocus?.(true));
      v.dom.addEventListener('focusout', (event) => {
        if (v.dom.contains(event.relatedTarget as HTMLElement | null)) return;
        clearTimeout(timer);
        hand();
        props.current.onFocus?.(false);
      });
      setReady(true);
      if (waitingFocus.current !== null) focus(waitingFocus.current);
    });
    return () => {
      alive = false;
      clearTimeout(timer);
      hand();
      if (made && !lossy.current) {
        props.current.onClashes?.(heldIn(made, readEditor(made)));
        props.current.onFiles?.(uploadsIn(made.ctx.get(editorViewCtx).state));
      }
      document.removeEventListener('pointerdown', point, true);
      document.removeEventListener('pointerup', point, true);
      document.removeEventListener('scroll', scroll, true);
      editor.current = null;
      void made?.destroy();
    };
  }, []);

  // What an agent writes arrives without moving the caret.
  useEffect(() => {
    if (!editor.current || lossy.current || value === known.current) return;
    const mine = readEditor(editor.current);
    if (mine !== known.current && canonical(mine) === value) {
      known.current = mine;
      return;
    }
    if (mine === value || canonical(mine) === value) return;
    known.current = value;
    writeEditor(editor.current, value);
  }, [value, ready]);

  useEffect(() => {
    if (ready && !unsafe) view().setProps({ editable: () => !props.current.readOnly });
  }, [readOnly, ready, unsafe]);

  const focus = (atEnd = false) => {
    if (lossy.current) return;
    if (!editor.current) return void (waitingFocus.current = atEnd);
    const v = view();
    if (atEnd) v.dispatch(v.state.tr.setSelection(TextSelection.atEnd(v.state.doc)));
    v.focus();
  };
  useImperativeHandle(ref, () => ({
    focus,
    read: () => (lossy.current ? props.current.value : editor.current ? canonical(readEditor(editor.current)) : known.current),
    reset(next) {
      known.current = next;
      if (editor.current) writeEditor(editor.current, next);
    },
    composing: () => !!editor.current && !lossy.current && view().composing,
    receive(body, news) {
      if (!editor.current || lossy.current) return false;
      known.current = body;
      receive(editor.current, body, news, () => readEditor(editor.current!));
      return true;
    },
    clearMarks: () => void (editor.current && !lossy.current && clearMarks(editor.current)),
    addFiles: (files) => void (lossy.current || addFiles(view(), files, { space, note })),
  }));

  const toggle = (name: string) => {
    const v = view();
    toggleMark(mark(v.state, name))(v.state, v.dispatch);
    v.focus();
  };

  if (unsafe) {
    const body = <MarkdownView value={value} />;
    return guard ? guard(body) : body;
  }
  return (
    <>
      {!ready && <MarkdownView value={value} />}
      <div ref={host} className="ed-host" data-variant={variant} hidden={!ready} />
      <input
        ref={picker}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          const files = [...event.target.files!];
          event.target.value = '';
          addFiles(view(), files, { space, note });
        }}
      />
      {slash && createPortal(<SlashMenu slash={slash} pick={pick} />, document.body)}
      {bar &&
        createPortal(
          <Floating x={bar.x} top={bar.top} bottom={bar.bottom} above>
            {linking ? (
              <input
                autoFocus
                aria-label={s.editor.link}
                placeholder={s.editor.linkHint}
                defaultValue={currentLink(view().state)}
                onKeyDown={(event) => {
                  event.stopPropagation();
                  if (event.key === 'Enter' || event.key === 'Escape') event.preventDefault();
                  if (event.key === 'Enter') link(event.currentTarget.value);
                  if (event.key === 'Escape') {
                    setLinking(false);
                    view().focus();
                  }
                }}
                onBlur={() => setLinking(false)}
              />
            ) : (
              <>
                <button
                  className="kind"
                  type="button"
                  aria-label={s.editor.kindOf}
                  aria-haspopup="menu"
                  onClick={(event) => void showMenu(event.currentTarget.getBoundingClientRect(), KINDS.map((kind) => ({ name: s.editor.kinds[kind], on: kind === bar.kind, run: () => (turn(view(), kind), view().focus()) })))}
                >
                  {s.editor.kinds[bar.kind]}
                  <Icon name="down" />
                </button>
                <button type="button" aria-label={s.editor.bold} aria-pressed={bar.marks.includes('strong')} onClick={() => toggle('strong')}>
                  <b>B</b>
                </button>
                <button type="button" aria-label={s.editor.italic} aria-pressed={bar.marks.includes('emphasis')} onClick={() => toggle('emphasis')}>
                  <i>I</i>
                </button>
                <button type="button" aria-label={s.editor.strike} aria-pressed={bar.marks.includes('strike_through')} onClick={() => toggle('strike_through')}>
                  <s>S</s>
                </button>
                <button type="button" aria-label={s.editor.code} aria-pressed={bar.marks.includes('inlineCode')} onClick={() => toggle('inlineCode')}>
                  {'<>'}
                </button>
                <button type="button" aria-label={s.editor.link} aria-pressed={bar.marks.includes('link')} onClick={() => setLinking(true)}>
                  <Icon name="link" />
                </button>
              </>
            )}
          </Floating>,
          document.body,
        )}
    </>
  );
}

/** Whether the board takes the text as it is: a text it refuses could never be saved again. */
const saves = (text: string): boolean => {
  try {
    return !!canonicalMarkdown(text);
  } catch {
    return false;
  }
};

const canonical = (text: string): string => {
  try {
    return canonicalMarkdown(text).body;
  } catch {
    return text;
  }
};

const currentLink = (state: EditorState): string => {
  let href = '';
  state.doc.nodesBetween(state.selection.from, state.selection.to, (node) => void (href ||= String(node.marks.find((m) => m.type.name === 'link')?.attrs.href ?? '')));
  return href;
};

function SlashMenu({ slash, pick }: { slash: Slash; pick: (id: SlashId) => void }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = box.current!;
    const h = el.offsetHeight;
    el.style.left = `${Math.max(8, Math.min(slash.x, innerWidth - el.offsetWidth - 8))}px`;
    el.style.top = `${slash.bottom + 6 + h > innerHeight - 8 && slash.top - 6 - h > 8 ? slash.top - 6 - h : slash.bottom + 6}px`;
    el.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  });
  return (
    <div className="slash" role="listbox" aria-label={s.editor.insert} ref={box} onPointerDown={(event) => event.preventDefault()}>
      {slash.items.map((id, i) => (
        <button key={id} type="button" role="option" tabIndex={-1} aria-selected={i === slash.index} onClick={() => pick(id)}>
          {s.editor.slash[id][0]}
        </button>
      ))}
    </div>
  );
}

function Floating({ x, top, bottom, children }: { x: number; top: number; bottom: number; above?: boolean; children: React.ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = box.current!;
    el.style.left = `${Math.max(8, Math.min(x - el.offsetWidth / 2, innerWidth - el.offsetWidth - 8))}px`;
    el.style.top = `${top - el.offsetHeight - 8 > 8 ? top - el.offsetHeight - 8 : bottom + 8}px`;
  });
  return (
    <div className="fmt" role="toolbar" aria-label={s.editor.format} ref={box} onPointerDown={(event) => (event.target as HTMLElement).matches('input') || event.preventDefault()}>
      {children}
    </div>
  );
}
