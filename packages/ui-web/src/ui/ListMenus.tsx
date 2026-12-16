import { togglePick } from '../actions.ts';
import { taskOf, projectsIn, viewOf, where } from '../derive.ts';
import { allIn, archiveFolder, archiveProject, askIn, held, lastUsed, moveTo, rename, setSeen, shiftFolder, shiftProject, spaceOf, toFolder } from '../list.ts';
import { lastInputWasKeyboard, showMenu, showPanel, type Place } from '../menu.ts';
import { platform, type MenuItems } from '../platform/index.ts';
import { S } from '../store.ts';
import { s } from '../strings/index.ts';
import { denied } from '../sync.ts';
import { iconPanel, quickAdd } from './Panels.tsx';
import { editProject, newProject } from './ProjectForm.tsx';
import { ProjectList } from './Projects.tsx';

const alt = (arrow: string) => (platform.os === 'mac' ? `⌥${arrow}` : `Alt + ${arrow}`);

/** The same options in the row, with the right button and on its page. `at` is asked when a panel opens. */
export function projectMenu(id: string, at: Place, end = false): void {
  const { project } = viewOf(id)!;
  const on = S.pick.includes(id);
  const filter: MenuItems = S.pick.length && where() !== 'project' ? [{ name: on ? s.home.removeTitle : s.home.addTitle, run: () => togglePick(id) }] : [];
  if (denied()) return;
  if (project.origin !== 'local') return showMenu(at, [{ name: s.list.menu.logo, run: () => iconPanel(at, id) }, ...filter, null, { name: s.list.menu.fromJira, disabled: true }], end);
  const list = projectsIn(project.space_id).map((p) => p.project.id);
  const i = list.indexOf(id);
  showMenu(
    at,
    [
      { name: s.list.addTask, run: () => (where() === 'home' ? askIn(id) : quickAdd(id)) },
      { name: s.list.menu.edit, run: () => editProject(id, at) },
      ...filter,
      null,
      { name: s.list.menu.folder, disabled: true },
      ...S.spaces.map((x) => ({ name: x.name, on: x.id === project.space_id, run: () => toFolder(id, x.id) })),
      null,
      { name: s.list.menu.up, hint: alt('↑'), disabled: i < 1, run: () => shiftProject(id, -1) },
      { name: s.list.menu.down, hint: alt('↓'), disabled: i === list.length - 1, run: () => shiftProject(id, 1) },
      // «Por ordenar» is where what has no project lands: it is always there.
      ...(project.is_inbox ? [] : [null, { name: s.list.menu.archive, run: () => archiveProject(id) }]),
    ],
    end,
  );
}

export function folderMenu(id: string, at: Place, end = false): void {
  const space = spaceOf(id);
  if (!space || denied()) return;
  const i = S.spaces.indexOf(space);
  const stays = held(id);
  showMenu(
    at,
    [
      { name: s.list.addProject, run: () => newProject(id) },
      { name: s.list.menu.rename, hint: 'F2', run: () => rename(id) },
      null,
      { name: s.list.menu.up, disabled: !i, run: () => shiftFolder(id, -1) },
      { name: s.list.menu.down, disabled: i === S.spaces.length - 1, run: () => shiftFolder(id, 1) },
      null,
      { name: s.list.menu.seen, on: space.agents_can_read, disabled: stays, run: () => setSeen(id, !space.agents_can_read) },
      { name: allIn(id).length ? s.list.menu.archiveFolder : s.list.menu.dropFolder, disabled: stays || S.spaces.length === 1, run: () => archiveFolder(id) },
      ...(stays ? [{ name: s.list.menu.held, disabled: true }] : []),
    ],
    end,
  );
}

/** Where the chosen tasks go. With the mouse they fly from here to their new row. */
export function movePanel(ids: readonly string[], at: Place, label: string = s.sort.otherLabel): void {
  if (!ids.length || denied()) return;
  const from = new Set(ids.map((id) => taskOf(id)?.project_id));
  const start = lastInputWasKeyboard() ? undefined : { x: (at.left + at.right) / 2 - 60, y: (at.top + at.bottom) / 2 };
  showPanel(at, label, () => (
    <div className="box plp">
      <ProjectList avoid={from.size === 1 ? [...from][0] : undefined} top={lastUsed()} pick={(id, made) => void moveTo(ids, id, { from: lastInputWasKeyboard() ? undefined : start, made })} />
    </div>
  ));
}

/** The open task of «Por ordenar»: its project, from the button beside where it is. */
export const giveProject = (button: HTMLElement): void => void (S.open && movePanel([S.open], button.getBoundingClientRect(), s.sort.giveLabel));

/** The chosen tasks: beside their button, clear of the bar that holds it. */
export function moveChosen(): void {
  const button = document.getElementById('sel-move')!, bar = button.parentElement!.getBoundingClientRect();
  const { left, right } = button.getBoundingClientRect();
  movePanel(S.sel, { left, right, top: bar.top, bottom: bar.bottom });
}
