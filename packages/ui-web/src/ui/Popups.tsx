import { Menu } from '@base-ui/react/menu';
import { Popover } from '@base-ui/react/popover';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Icon } from '../icons.tsx';
import { closePopup, popups, type Place, type Popup } from '../menu.ts';
import type { MenuEntry, MenuItems } from '../platform/index.ts';

const anchor = (at: Place) => ({ getBoundingClientRect: () => DOMRect.fromRect({ x: at.left, y: at.top, width: at.right - at.left, height: at.bottom - at.top }) });

const Items = ({ items }: { items: MenuItems }) =>
  items.map((item, i) => {
    if (!item) return <Menu.Separator key={i} className="rule" />;
    if (item.sure) return <Sure key={i} item={item} />;
    const inner = (
      <>
        {item.on ? <Icon name="check" /> : <span className="i" />}
        <span>
          {item.name}
          {item.note && <small>{item.note}</small>}
        </span>
        {item.hint && <kbd>{item.hint}</kbd>}
        {item.out && <Icon name="out" />}
      </>
    );
    if (item.items)
      return (
        <Menu.SubmenuRoot key={i}>
          <Menu.SubmenuTrigger className="opt" disabled={item.disabled}>
            {inner}
            <Icon name="next" />
          </Menu.SubmenuTrigger>
          <Menu.Portal>
            <Menu.Positioner className="pos" sideOffset={4} alignOffset={-5}>
              <Menu.Popup className="menu sys">
                <Items items={item.items} />
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.SubmenuRoot>
      );
    const run = () => {
      closePopup();
      item.run?.();
    };
    const kind = item.note ? 'opt two' : 'opt';
    return item.on === undefined ? (
      <Menu.Item key={i} className={kind} disabled={item.disabled} label={item.name} aria-label={item.label} onClick={run}>
        {inner}
      </Menu.Item>
    ) : (
      <Menu.CheckboxItem key={i} className={kind} disabled={item.disabled} checked={item.on} label={item.name} aria-label={item.label} onClick={run}>
        {inner}
      </Menu.CheckboxItem>
    );
  });

/** A choice hard to take back: the first tap asks again, in red, and the second one runs it. */
function Sure({ item }: { item: MenuEntry }) {
  const [armed, arm] = useState(false);
  return (
    <Menu.Item
      className={armed ? 'opt end armed' : 'opt end'}
      label={item.name}
      closeOnClick={armed}
      onClick={() => {
        if (!armed) return arm(true);
        closePopup();
        item.run?.();
      }}
    >
      <span className="i" />
      <span>{armed ? item.sure : item.name}</span>
    </Menu.Item>
  );
}

type MenuPopup = Extract<Popup, { kind: 'menu' }>;

/** A menu of the system: it is there at once, and fades a moment when it goes. */
function MenuView({ open, shown }: { open: MenuPopup; shown: boolean }) {
  const change = (on: boolean) => !on && popups.get() === open && closePopup();
  const back = () => (popups.get() ? false : open.next?.() ?? (open.back?.isConnected ? open.back : true));
  return (
    <Menu.Root open={shown} modal={false} onOpenChange={change} onOpenChangeComplete={(on) => !on && popups.gone(open.id)}>
      <Menu.Portal>
        <Menu.Positioner className="pos" anchor={anchor(open.at)} align={open.end ? 'end' : 'start'} sideOffset={4} collisionPadding={8}>
          <Menu.Popup className={open.tag ? `menu sys ${open.tag}` : 'menu sys'} finalFocus={back}>
            {open.head ? (
              <Menu.Group>
                <Menu.GroupLabel className="m-head">{open.head}</Menu.GroupLabel>
                <Items items={open.items} />
              </Menu.Group>
            ) : (
              <Items items={open.items} />
            )}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

/** Like the ones of the system, a menu goes when the window loses the focus or something under it scrolls. */
function useCloseMenu(open: Popup | null) {
  const menu = open?.kind === 'menu';
  useEffect(() => {
    if (!menu) return;
    const scrolled = (e: Event) => !(e.target instanceof Element && e.target.closest('.pos')) && closePopup();
    addEventListener('blur', closePopup);
    addEventListener('scroll', scrolled, true);
    return () => {
      removeEventListener('blur', closePopup);
      removeEventListener('scroll', scrolled, true);
    };
  }, [menu, open?.id]);
}

/** Every menu and panel that floats. One at a time. */
export function Popups() {
  const open = useSyncExternalStore(popups.subscribe, popups.get);
  const leaving = useSyncExternalStore(popups.subscribe, popups.leaving);
  useCloseMenu(open);
  // In one list with keys, so the menu that closes stays the same one while it fades.
  const views = [];
  if (leaving && leaving !== open && leaving.kind === 'menu') views.push(<MenuView key={leaving.id} open={leaving} shown={false} />);
  if (open?.kind === 'menu') views.push(<MenuView key={open.id} open={open} shown />);
  else if (open) {
    // An option can open a panel: the menu that closes behind it does not close that one.
    const change = (on: boolean) => !on && popups.get() === open && closePopup();
    const back = () => (popups.get() ? false : open.next?.() ?? (open.back?.isConnected ? open.back : true));
    views.push(
      <Popover.Root key={open.id} open onOpenChange={change}>
        <Popover.Portal>
          <Popover.Positioner className="pos" anchor={anchor(open.at)} align={open.end ? 'end' : 'start'} collisionPadding={8} {...(open.side ? { side: 'right', sideOffset: 12, alignOffset: -14 } : { sideOffset: 6 })}>
            <Popover.Popup className={open.still ? 'menu now' : 'menu'} aria-label={open.label} finalFocus={back}>
              {open.content(closePopup)}
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>,
    );
  }
  return <>{views}</>;
}
