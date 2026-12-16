import { bump, seeNew, showSubs, go, jiraHint, moveCard, pick, togglePick, undo } from './actions.ts';
import { cardEl, rowEl } from './commit.ts';
import { columns, external, projectsIn, pickedSpace, taskOf, where } from './derive.ts';
import { closeCard, openCard } from './detail.ts';
import { prefetch } from './documents.ts';
import { dragging, justDragged, release } from './drag.ts';
import { closeEnlarged, isEnlarged } from './editor/enlarge.ts';
import { choose as chooseTask, clear, idOf, newFolder, pickable, rename, shiftProject } from './list.ts';
import { closePopup, point, popupOpen, showMenu } from './menu.ts';
import { platform } from './platform/index.ts';
import { openSettings } from './settings.ts';
import { dropHeld, justSorted, sorting } from './sideDrag.ts';
import { endLift, fromBar, isFull, lifting, setFull } from './panel.ts';
import { reading, S, update } from './store.ts';
import { firstClose } from './ui/Away.tsx';
import { s } from './strings/index.ts';
import { denied, markSeen, openLink, pull, skip } from './sync.ts';
import { choice, choose, THEMES, type Choice } from './theme.ts';
import { centerKey, centerOpen, closeCenter, openCenter, swapCenter, toggleFind, unfilter } from './center.ts';
import { closeLife, focusCapture, isLife, lifeMenu, openLife, setHide } from './life.ts';
import { folderMenu, giveProject, moveChosen, movePanel, projectMenu } from './ui/ListMenus.tsx';
import { cardMenu } from './ui/Panels.tsx';
import { closeTaskPast, closeTime, openTaskPast, openTime } from './ui/Past.tsx';
import { openPage } from './ui/Project.tsx';
import { newProject } from './ui/ProjectForm.tsx';

const all = (selector: string, root: ParentNode = document) => [...root.querySelectorAll<HTMLElement>(selector)];
const command = (e: MouseEvent | KeyboardEvent) => (platform.os === 'mac' ? e.metaKey : e.ctrlKey);
const writing = (el: Element | null) => !!el?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])');
const ITEM = 'li[data-id], .row[data-p]';

/** One step back: from a page to its project, from a project to all of them. */
const up = () => {
  if (S.life.page) closeLife();
  else if (S.page) openPage(null);
  else if (S.pick.length) pick([]);
};
const search = () => openCenter('find');
const add = () => {
  if (centerOpen()) return swapCenter('make');
  if (denied()) return;
  // Inside Vida a new task is one of Vida: its own field.
  if (focusCapture()) return;
  openCenter('make');
};

/** The history of what is open: the task, or else the page. */
const history = () => {
  const task = taskOf(S.open);
  const doc = document.querySelector<HTMLElement>('#project.on .r3-meta')?.dataset.doc;
  if (task) {
    if (!external(task)) void openTaskPast(task.id);
  } else if (doc) void openTime(doc);
};

/** Each list has one stop for the Tab key; the arrows go through the rest. */
export function rove(): void {
  for (const group of ['#ink-list', '#side', '#board']) {
    const list = all(`${group} :is(${ITEM})`);
    if (list[0] && !list.some((el) => el.tabIndex === 0)) list[0].tabIndex = 0;
  }
}

function click(e: MouseEvent): void {
  if (justDragged() || justSorted() || e.defaultPrevented) return;
  const t = e.target as Element;
  if (t.closest('#side input, .cx')) return;
  const b = t.closest('button');
  if (b) {
    const x = b.dataset;
    if (x.fold) return update(() => (S.unfold = S.unfold.has(x.fold!) ? new Set([...S.unfold].filter((id) => id !== x.fold)) : new Set([...S.unfold, x.fold!])));
    if (x.add) return togglePick(x.add);
    if (x.pick !== undefined) return pick([]);
    if (x.area) return pick(pickedSpace()?.id === x.area ? [] : projectsIn(x.area).map((p) => p.project.id));
    if (x.view) return go(x.view as 'home' | 'board');
    if (x.open && b.closest('.card, .so')) return openCard(x.open, { source: b.closest<HTMLElement>('.so') ?? b });
    if (b.id === 'add') return void (focusCapture() || openCenter('make', { src: 'add', click: true }));
    if (b.id === 'subs') return showSubs(!S.subs);
    return;
  }
  if (isEnlarged()) return;
  const card = t.closest<HTMLElement>('.card, .ink-item');
  // The Jira entry of «Dónde quedaste» is not a task: only its lines open one.
  if (card && !card.dataset.id) return;
  if (card) return S.open === card.dataset.id ? closeCard() : openCard(card.dataset.id!, { source: card });
  const so = t.closest<HTMLElement>('.so');
  if (so) return openCard(so.dataset.id!, { source: so });
  const row = t.closest<HTMLElement>('.row[data-p]');
  if (row) {
    const id = row.dataset.p!;
    if (command(e)) return togglePick(id);
    return pick(S.pick.length === 1 && S.pick[0] === id && !S.page ? [] : [id]);
  }
  if (S.open && !t.closest('#detail, label')) closeCard();
}

/** ⌘ or Ctrl adds a task to the choice, and ⇧ everything up to it. Before any other click. */
function chooseClick(e: MouseEvent): void {
  const t = e.target as Element;
  const el = !t.closest('.cx') && pickable(t);
  if (!el || !(e.metaKey || e.ctrlKey || e.shiftKey) || t.closest('[data-fold]')) return;
  e.preventDefault();
  e.stopPropagation();
  if (!justDragged() && !justSorted()) chooseTask(idOf(el), e.shiftKey);
}

function context(e: MouseEvent): void {
  const t = e.target as Element;
  if (t.closest('.cx')) return void (platform.app && !writing(t) && e.preventDefault());
  const el = t.closest<HTMLElement>('.card, .ink-item, .so, [data-open]');
  const life = t.closest<HTMLElement>('.v-row[data-vid]');
  if (life && !writing(t)) {
    e.preventDefault();
    return lifeMenu(life.dataset.vid!, e.clientX || e.clientY ? point(e.clientX, e.clientY) : life.getBoundingClientRect());
  }
  const line = t.closest<HTMLElement>('#side .row[data-p], #side h3[data-folder]');
  if (line && !writing(t)) {
    e.preventDefault();
    // The menu key gives no place: next to the line.
    const at = e.clientX || e.clientY ? point(e.clientX, e.clientY) : line.getBoundingClientRect();
    return line.dataset.p ? projectMenu(line.dataset.p, at) : folderMenu(line.dataset.folder!, at);
  }
  if (el) {
    e.preventDefault();
    const id = (t.closest<HTMLElement>('[data-open]') ?? el).dataset.open ?? el.dataset.id;
    return void (id && cardMenu(id, point(e.clientX, e.clientY)));
  }
  if (t.closest('#toolbar') && !writing(t)) {
    e.preventDefault();
    return showMenu(point(e.clientX, e.clientY), [...THEMES.map((x) => ({ name: s.theme[x], on: choice() === x, run: () => choose(x) })), null, { name: s.settings.open, run: () => openSettings() }]);
  }
  // In a window of its own there is nothing to reload or to inspect.
  if (platform.app && !writing(t) && !getSelection()?.toString()) e.preventDefault();
}

function arrows(e: KeyboardEvent, el: HTMLElement): void {
  const k = e.key;
  e.preventDefault();
  if (el.dataset.p) {
    const list = all('#side .row[data-p]');
    const next = list[list.indexOf(el) + (k === 'ArrowDown' ? 1 : k === 'ArrowUp' ? -1 : 0)];
    return next?.focus();
  }
  const side = k === 'ArrowRight' ? 1 : k === 'ArrowLeft' ? -1 : 0;
  const list = el.parentElement!;
  if (list.matches('.l-cell')) return laneArrows(e, el, list);
  const items = all(':scope > li[data-id]', list);
  const i = items.indexOf(el);
  const down = k === 'ArrowDown';
  const lists = all('#board.on ul[data-col]');
  const column = lists.indexOf(list);
  if (!side) {
    const next = items[i + (down ? 1 : -1)];
    // The Jira project is below the columns, or above them when he put it there.
    if (!next && column >= 0 && down !== laneOnTop()) return all('#board.on .lane:not(.shut) li[data-id]').at(down ? 0 : -1)?.focus();
    return next?.focus();
  }
  let n = column + side;
  if (column < 0) return;
  if (e.shiftKey) {
    const id = el.dataset.id!;
    const to = columns()[n];
    const task = taskOf(id);
    if (task && external(task)) return jiraHint(id);
    if (!to || !task || denied()) return;
    const first = lists[n]!.querySelector<HTMLElement>(':scope > .card')?.dataset.id;
    moveCard(id, to.category, { quick: true, ...(first && { before: first }) });
    if (!popupOpen()) cardEl(id)?.focus();
    return;
  }
  while (lists[n] && !lists[n]!.querySelector(':scope > li[data-id]')) n += side;
  const there = lists[n] && all(':scope > li[data-id]', lists[n]);
  there?.[Math.min(i, there.length - 1)]?.focus();
}

/** The Jira project goes like a grid: across its columns, and down its rows. ⇧ and an arrow says where it moves. */
function laneArrows(e: KeyboardEvent, el: HTMLElement, cell: HTMLElement): void {
  if (e.shiftKey) return jiraHint(el.dataset.id!);
  const at = (row: number, col: number) => document.querySelector<HTMLElement>(`#board .l-cell[data-sw="${row}"][data-c="${col}"]`);
  const [row, col] = [Number(cell.dataset.sw), Number(cell.dataset.c)];
  const items = all(':scope > li[data-id]', cell);
  const i = items.indexOf(el);
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    const side = e.key === 'ArrowRight' ? 1 : -1;
    for (let x = col + side, there = at(row, x); there; x += side, there = at(row, x)) {
      const cards = all(':scope > li[data-id]', there);
      if (cards.length) return cards[Math.min(i, cards.length - 1)]!.focus();
    }
    return;
  }
  const by = e.key === 'ArrowDown' ? 1 : -1;
  const next = items[i + by];
  if (next) return next.focus();
  const rows = all('#board .l-sw').length;
  for (let y = row + by; y >= 0 && y < rows; y += by) {
    const there = at(y, col);
    const cards = there ? all(':scope > li[data-id]', there) : [];
    if (cards.length) return cards.at(by > 0 ? 0 : -1)!.focus();
  }
  if (by > 0 !== laneOnTop()) return;
  // Past the Jira project, toward his tasks: the closest column with cards in it.
  const near = all('#board.on ul[data-col]')
    .map((x, n) => ({ far: Math.abs(n - col), cards: all(':scope > li[data-id]', x) }))
    .filter((x) => x.cards.length)
    .sort((a, b) => a.far - b.far)[0];
  near?.cards.at(by > 0 ? 0 : -1)?.focus();
}
const laneOnTop = (): boolean => !!document.querySelector('#board .sheet[data-lane="top"]');

/** The list of what has no project: the arrows go through it, and with ⇧ they choose. */
function sortKey(e: KeyboardEvent, el: HTMLElement): void {
  const id = el.dataset.id!;
  const next = e.key === 'ArrowDown' ? el.nextElementSibling : e.key === 'ArrowUp' ? el.previousElementSibling : null;
  const run = e.key === 'Enter' ? () => openCard(id, { source: el, quick: true }) : e.key === ' ' ? () => chooseTask(id, e.shiftKey) : e.key === 'm' ? () => movePanel([id], el.getBoundingClientRect()) : null;
  if (!run && !e.key.startsWith('Arrow')) return;
  e.preventDefault();
  run?.();
  if (!(next instanceof HTMLElement)) return;
  next.focus();
  if (e.shiftKey) for (const one of [id, next.dataset.id!]) if (!S.sel.includes(one)) chooseTask(one);
}

function key(e: KeyboardEvent): void {
  if (e.defaultPrevented || e.isComposing || busy) return;
  const k = e.key;
  const t = e.target as Element;
  const typing = writing(t);
  const cmd = command(e);
  const run = (what: () => void) => {
    e.preventDefault();
    what();
  };
  if (k === 'Escape') {
    if (lifting()) return endLift(true);
    if (dragging()) return release(true);
    if (sorting()) return dropHeld(true);
    if (S.play) return skip();
    if (S.time) return closeTime();
    if (S.past) return closeTaskPast();
    if (S.open) return closeCard();
    if (S.sel.length && !typing) return clear();
    if (S.filter) return unfilter();
    if (S.q) return update(() => (S.q = ''));
    if (typing) return (t as HTMLElement).blur();
    // Full is not a place: Esc leaves it before it goes back.
    if (isFull() && where() === 'board') return setFull(false);
    return up();
  }
  if (cmd && k === ',' && S.mode === 'ready') return run(openSettings);
  if (where() === 'blank') return;
  const line = t.closest<HTMLElement>('#side .row[data-p]');
  if (e.altKey && line && t === line && (k === 'ArrowUp' || k === 'ArrowDown'))
    return run(() => {
      shiftProject(line.dataset.p!, k === 'ArrowUp' ? -1 : 1);
      rowEl(line.dataset.p!)?.focus();
    });
  if (e.altKey) return;
  if (cmd && e.shiftKey && k.toLowerCase() === 'n') return run(() => newProject());
  // In a page, ⌘K with text chosen is a link: the editor took it before this.
  if (cmd && k.toLowerCase() === 'k' && !e.shiftKey) return run(toggleFind);
  if (cmd && k.toLowerCase() === 'z' && !e.shiftKey && !typing) return run(() => void undo());
  if ((cmd && k === 'f') || (!typing && !cmd && k === '/')) return run(search);
  if (cmd && k === '[') return run(up);
  if ((cmd || !typing) && (k === '1' || k === '2')) return run(() => go(k === '1' ? 'home' : 'board'));
  if ((cmd || !typing) && k === 'n') return run(add);
  if (typing || cmd || e.ctrlKey || e.metaKey) return;
  if (k === 's' && where() === 'board') return showSubs(!S.subs);
  const folder = t.closest<HTMLElement>('#side h3[data-folder]');
  if (k === 'F2' && folder) return run(() => rename(folder.dataset.folder!));
  if (k === 'm' && S.sel.length) return run(moveChosen);
  const give = document.querySelector<HTMLElement>('#detail .d-give');
  if (k === 'm' && give && (t === document.body || t.closest('#detail'))) return run(() => giveProject(give));
  const task = t.closest<HTMLElement>('#project .so, #board .card');
  if (k.toLowerCase() === 'x' && task) return run(() => chooseTask(task.dataset.id!, e.shiftKey));
  if (task && t === task && task.matches('.so')) return sortKey(e, task);
  const el = t.closest<HTMLElement>(ITEM);
  if (!el || !el.closest('#side, #ink-list, #board')) return;
  if (k === 'Enter' || k === ' ') {
    if (t !== el) return;
    return run(() => (el.dataset.p ? pick([el.dataset.p]) : openCard(el.dataset.id!, { source: el, quick: true })));
  }
  if (k === 'm' && el.dataset.id) return run(() => cardMenu(el.dataset.id!, el.getBoundingClientRect()));
  if (k.startsWith('Arrow')) arrows(e, el);
}

const WRITES = '.chip:is(button, label), .st, .grip, .att button, .d-say, #add, .mini.add:not([data-view]), .s-edit, #p-logo, .r3-fan, #project [role="textbox"]:not(.ProseMirror), form input';
/** Without the server, what writes says why it does not. */
function readOnly(e: MouseEvent): void {
  const t = e.target as Element;
  if (!reading() || e.button || !t.closest('#window')) return;
  if (t.closest(WRITES)) {
    e.preventDefault();
    e.stopPropagation();
    denied();
  } else if (e.type === 'click' && t.closest('.ProseMirror, textarea') && !t.closest('a, button, figure, img, video') && !getSelection()?.toString()) denied();
}

/** A menu or an enlarged picture was there when the key came: the key is for it. */
let busy = false;

/** The menu bar of the Mac takes the keys first and sends what they mean. */
function fromMenu(id: string): void {
  if (id.startsWith('theme:')) return choose(id.slice(6) as Choice);
  // The settings moved this device to another address.
  if (id === 'restart') return location.reload();
  // The window closes for the first time while others see the board.
  if (id === 'first-close') return firstClose();
  // A `tablero://` link, from another computer that has the board now.
  if (id === 'link') return void openLink();
  if (S.mode !== 'ready') return;
  if (id === 'undo' || id === 'redo') {
    const at = document.activeElement;
    const again = id === 'redo';
    if (at?.closest('.ProseMirror')) at.dispatchEvent(new KeyboardEvent('keydown', { key: again ? 'Z' : 'z', code: 'KeyZ', keyCode: 90, metaKey: true, shiftKey: again, bubbles: true, cancelable: true }));
    else if (writing(at)) document.execCommand(id);
    else if (!again) void undo();
    return;
  }
  if (id === 'goto' && document.activeElement?.closest('.ProseMirror') && !getSelection()?.isCollapsed) {
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', keyCode: 75, metaKey: true, bubbles: true, cancelable: true }));
    return;
  }
  if (id === 'settings') return openSettings();
  // From the box over the other apps: «Ver» brings the window here, and the row that got it grows.
  if (id.startsWith('see:')) return void seeFromBox(id.slice(4));
  if (id.startsWith('bump:')) return bump(id.slice(5));
  // The system already turned its check: it is said again even when nothing changes.
  if (id === 'lane-full' || id === 'lane-top') return fromBar(id);
  if (id === 'life-hide') return setHide(!S.life.hide, true);
  if (popupOpen() || isEnlarged() || where() === 'blank') return;
  const commands: Record<string, () => void> = { new: add, 'new-project': () => newProject(), 'new-folder': newFolder, find: search, home: () => go('home'), board: () => go('board'), back: up, history, goto: toggleFind };
  commands[id]?.();
}

/** It may have just arrived: the board asks for it first. */
async function seeFromBox(id: string): Promise<void> {
  if (!taskOf(id)) await pull();
  const t = taskOf(id);
  if (!t) return;
  closePopup();
  if (centerOpen()) closeCenter({ quick: true });
  if (isLife(t.project_id)) openLife(id);
  else seeNew(id);
}

export function listenToKeys(): void {
  const host = document.getElementById('window')!;
  let dwell = 0;
  host.addEventListener('click', chooseClick, true);
  host.addEventListener('click', click);
  // With ⇧ it chooses tasks, not text.
  host.addEventListener('mousedown', (e) => void (e.shiftKey && pickable(e.target as Element) && e.preventDefault()));
  host.addEventListener('contextmenu', context);
  document.addEventListener('pointerdown', readOnly, true);
  document.addEventListener('click', readOnly, true);
  document.addEventListener(
    'keydown',
    (e) => {
      busy = popupOpen() || isEnlarged() || !!S.settings || centerOpen();
      if (e.key === 'Escape' && isEnlarged()) closeEnlarged();
      // ⇧⌘. or Ctrl+Mayús+. hides Vida from anywhere, even while writing: the screen may be shared right now.
      if (e.code === 'Period' && e.shiftKey && (e.metaKey || e.ctrlKey) && !e.altKey && !e.repeat) {
        e.preventDefault();
        e.stopPropagation();
        setHide(!S.life.hide, true);
        return;
      }
      centerKey(e);
    },
    true,
  );
  document.addEventListener('keydown', key);
  document.addEventListener('focusin', (e) => {
    const el = e.target as HTMLElement;
    const group = el.matches(ITEM) && el.closest('#ink-list, #side, #board');
    if (group) for (const x of all(ITEM, group)) x.tabIndex = x === el ? 0 : -1;
  });
  document.addEventListener('pointerover', (e) => {
    clearTimeout(dwell);
    const t = e.target as Element;
    const id = t.closest?.<HTMLElement>('.card, .ink-item')?.dataset.id ?? t.closest?.<HTMLElement>('[data-open]')?.dataset.open;
    if (id && !dragging()) prefetch(id);
    const el = t.closest?.<HTMLElement>('.card.new');
    if (el && !S.play) dwell = window.setTimeout(() => !dragging() && el.matches(':hover') && markSeen(el.dataset.id!), 1400);
  });
  platform.onCommand(fromMenu);
  if (!platform.app) return;
  // The top of the window moves it, as in any other app.
  host.addEventListener('mousedown', (e) => {
    const t = e.target as Element;
    if (e.button || e.clientY > 56 || t.closest('button, input, label, select, #detail, .card, .row, .captions, .l-head')) return;
    if (e.detail === 2) platform.window.toggleMaximize();
    else platform.window.drag();
  });
}
