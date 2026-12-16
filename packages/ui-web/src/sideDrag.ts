import { flushSync } from 'react-dom';
import { landChip, moveChip, showChip } from './chip.ts';
import { commit, folderEl, rowEl } from './commit.ts';
import { external, projectsIn, taskOf, viewOf, where } from './derive.ts';
import { folderSpot, idOf, moveTo, placeFolder, placeNow, reorder, saveFolderPlace, savePlace, spaceOf } from './list.ts';
import { closePopup } from './menu.ts';
import { rectOf } from './motion.ts';
import { reading, S, update } from './store.ts';
import { s } from './strings/index.ts';
import { denied, hands, toast } from './sync.ts';

// The list under the hand: projects and folders change place, and a task let go over a project goes to it.

const FAR = 5;
const TASKS = '#project .so[data-id], #project .mini[data-open], #project .p-launch li button[data-open]';

/** What is held. `move` follows the pointer, `drop` ends it. */
interface Held {
  move: (x: number, y: number) => void;
  drop: (cancel: boolean) => void;
}
let press: { x: number; y: number; pointer: number; lift: () => Held | null } | null = null;
let held: Held | null = null;
let letGo = 0;

export const sorting = (): boolean => held !== null;
export const justSorted = (): boolean => performance.now() < letGo;

/** The project of his under the pointer. */
export const rowAt = (x: number, y: number): string | null => {
  const id = document
    .elementsFromPoint(x, y)
    .map((el) => el.closest<HTMLElement>('#side .row[data-p]'))
    .find(Boolean)?.dataset.p;
  return id && viewOf(id)?.project.origin === 'local' ? id : null;
};
export const light = (id: string | null): void => void (S.over !== id && flushSync(() => update(() => (S.over = id))));
/** The whole choice goes along when the one in the hand is part of it. */
export const group = (id: string): readonly string[] => (S.sel.includes(id) ? S.sel : [id]);

function scroll(y: number): void {
  const side = document.getElementById('side')!;
  const r = side.getBoundingClientRect();
  if (y > r.bottom - 70) side.scrollTop += 6;
  else if (y < r.top + 30) side.scrollTop -= 6;
}
const inside = (x: number, y: number) => {
  const r = document.getElementById('side')!.getBoundingClientRect();
  return x >= r.left && x <= r.right && y >= r.top - 30 && y <= r.bottom + 10;
};

function liftProject(id: string): Held | null {
  const { project } = viewOf(id)!;
  if (project.origin !== 'local') {
    press = null;
    letGo = performance.now() + 300;
    toast(s.list.stays(project.name, project.space));
    return null;
  }
  const [list, was] = [S.projects, placeNow(id)];
  showChip(project.name, rowEl(id)!.querySelector('.logo'), 0, 0);
  commit(() => Object.assign(S, { lift: { kind: 'project', id }, ask: null }));
  return {
    move(x, y) {
      if (!inside(x, y)) return;
      scroll(y);
      const space = S.spaces.findLast((f) => y >= rectOf(folderEl(f.id)!).y) ?? S.spaces[0]!;
      const shut = S.fold.has(space.id);
      const rest = projectsIn(space.id).filter((p) => p.project.id !== id);
      const before = shut
        ? null
        : (rest.find((p) => {
            const r = rectOf(rowEl(p.project.id)!);
            return y < r.y + r.h / 2;
          })?.project.id ?? null);
      const mine = projectsIn(space.id).map((p) => p.project.id);
      const over = shut ? space.id : null;
      if (mine.includes(id) && (mine[mine.indexOf(id) + 1] ?? null) === before && S.over === over) return;
      commit(() => {
        S.over = over;
        reorder(id, space.id, before);
      });
    },
    drop(cancel) {
      const now = placeNow(id);
      const same = JSON.stringify(now) === JSON.stringify(was);
      commit(() => {
        Object.assign(S, { lift: null, over: null });
        if (cancel || same) S.projects = list;
      });
      landChip(rowEl(id)?.offsetParent ? rowEl(id) : folderEl(viewOf(id)!.project.space_id));
      if (!cancel && !same) savePlace(id, was);
    },
  };
}

function liftFolder(id: string): Held {
  const [list, was] = [S.spaces, folderSpot(id)];
  showChip(spaceOf(id)!.name, folderEl(id)!.querySelector('.f-ic svg'), 0, 0);
  commit(() => Object.assign(S, { lift: { kind: 'folder', id }, ask: null }));
  return {
    move(x, y) {
      if (!inside(x, y)) return;
      scroll(y);
      const rest = S.spaces.filter((f) => f.id !== id);
      const i = rest.findIndex((f) => {
        const r = rectOf(folderEl(f.id)!);
        return y < r.y + r.h / 2;
      });
      const at = i < 0 ? rest.length : i;
      if (S.spaces[at]?.id !== id) commit(() => placeFolder(id, at));
    },
    drop(cancel) {
      const same = S.spaces.every((f, i) => f.id === list[i]?.id);
      commit(() => {
        S.lift = null;
        if (cancel) S.spaces = list;
      });
      folderEl(id)?.scrollIntoView({ block: 'nearest' });
      landChip(folderEl(id));
      if (!cancel && !same) saveFolderPlace(id, was);
    },
  };
}

function liftTask(id: string): Held {
  if (!S.sel.includes(id)) update(() => (S.sel = []));
  const ids = group(id);
  showChip(ids.length > 1 ? s.sort.chosen(ids.length) : taskOf(id)!.title, null, 0, 0);
  return {
    move: (x, y) => light(rowAt(x, y)),
    drop(cancel) {
      const to = cancel ? null : S.over;
      light(null);
      landChip(to ? rowEl(to) : document.querySelector(`#project .so[data-id="${id}"], #project [data-open="${id}"]`));
      if (to) void moveTo(ids, to);
    },
  };
}

export function dropHeld(cancel = false): void {
  press = null;
  const mine = held;
  held = null;
  if (!mine) return;
  letGo = performance.now() + 50;
  hands.drag = false;
  document.documentElement.classList.remove('dragging');
  mine.drop(cancel);
}

export function listenToList(): void {
  document.addEventListener('pointerdown', (e) => {
    const t = e.target as Element;
    if (held) return;
    press = null;
    if (e.button || !e.isPrimary || e.pointerType === 'touch' || e.metaKey || e.ctrlKey || e.shiftKey || reading()) return;
    const base = { x: e.clientX, y: e.clientY, pointer: e.pointerId };
    const piece = t.closest<HTMLElement>('#side .row[data-p], #side h3[data-folder]');
    if (piece) {
      if ((where() === 'home' && S.q.trim()) || t.closest('input, .r-do, button.f-ic, .r-add') || S.naming) return;
      const { p, folder } = piece.dataset;
      press = { ...base, lift: () => (p ? liftProject(p) : liftFolder(folder!)) };
      return;
    }
    const el = t.closest<HTMLElement>(TASKS);
    const task = el && taskOf(idOf(el));
    if (task && !external(task) && !task.parent && !t.closest('.so-tick')) press = { ...base, lift: () => liftTask(task.id) };
  });
  document.addEventListener('pointermove', (e) => {
    if (!press || e.pointerId !== press.pointer) return;
    if (!held) {
      if (Math.hypot(e.clientX - press.x, e.clientY - press.y) < FAR || denied()) return;
      closePopup();
      held = press.lift();
      if (!held) return;
      hands.drag = true;
      document.documentElement.classList.add('dragging');
      getSelection()?.removeAllRanges();
      try {
        document.getElementById('window')!.setPointerCapture(e.pointerId);
      } catch {
        // The pointer is already gone: the release comes next.
      }
    }
    moveChip(e.clientX, e.clientY);
    held.move(e.clientX, e.clientY);
  });
  document.addEventListener('pointerup', () => dropHeld());
  document.addEventListener('pointercancel', () => dropHeld(true));
}
