import { APP_VERSION, PAIRING_MINUTES, UnreachableError, type TokenInfo, type UploadLimits } from '@task-board/core';
import { EASE, MS } from '@task-board/tokens';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { encode } from 'uqr';
import { nameOf, viewOf } from '../derive.ts';
import { unroll } from '../editor/Clash.tsx';
import { sizeText } from '../files.ts';
import { Icon, type IconName } from '../icons.tsx';
import { popupOpen, showMenu } from '../menu.ts';
import { reduced } from '../motion.ts';
import { kindOf } from '../reach.ts';
import { platform } from '../platform/index.ts';
import { TABS, type SettingsTab } from '../settings.ts';
import { S, update } from '../store.ts';
import { s } from '../strings/index.ts';
import { api, connect, details, serverUrl } from '../sync.ts';
import { choice, choose, THEMES, type Choice } from '../theme.ts';
import { atTime } from '../words.ts';
import { Backup } from './Backup.tsx';
import { pairAgain } from './Connect.tsx';
import { JiraLink } from './JiraLink.tsx';
import { Move } from './Move.tsx';
import { Logo } from './Pieces.tsx';
import { HotkeyRow } from './Hotkey.tsx';
import { Away, ease, Form, here, live, quiet, Row, tell, Tell, useMe, useStorage, wrong } from './SettingsParts.tsx';

const ICONS: Record<SettingsTab, IconName> = { devices: 'mac', links: 'plug', copies: 'copies', move: 'away', disk: 'disk' };
// Devices

const usedAt = (t: TokenInfo): string => {
  const at = t.last_used_at ?? (t.kind === 'device' ? t.created_at : null);
  return !at ? s.settings.never : Date.now() - Date.parse(at) < 60_000 ? s.settings.now : s.settings.at(atTime(at));
};
const putToken = (next: TokenInfo): void => void details.setQueryData<TokenInfo[]>(['tokens'], (list) => list?.map((x) => (x.id === next.id ? next : x)));

const qrPath = (text: string): { size: number; d: string } => {
  const { data, size } = encode(text, { ecc: 'M', border: 2 });
  return { size, d: data.flatMap((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : ''))).join('') };
};
const Qr = ({ size, d }: { size: number; d: string }) => (
  <svg viewBox={`0 0 ${size} ${size}`} aria-hidden="true" shapeRendering="crispEdges">
    <path d={d} />
  </svg>
);

const easeIn = (el: Element | null) => ease(el);

/** The code for another device. `url`: the address it opens, when this device sees the board at another one. `say`: other words, and the name of the button. */
export function Pair({ cancel, url, say }: { cancel: () => void; url?: string | null | undefined; say?: { title: string; help: string; cancel: string } }) {
  const [code, setCode] = useState<{ text: string; until: number } | null>(null);
  const [now, setNow] = useState(Date.now);
  const ask = () =>
    api()
      .pairingCode()
      .then(
        (made) => {
          setNow(Date.now());
          setCode({ text: made.code, until: Date.now() + PAIRING_MINUTES * 60_000 });
        },
        (error: unknown) => {
          wrong(error);
          if (!code) cancel();
        },
      );
  useEffect(() => void ask(), []);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const left = code ? Math.max(0, Math.ceil((code.until - now) / 1000)) : PAIRING_MINUTES * 60;
  const shown = code?.text.replace('-', ' ') ?? '';
  const qr = useMemo(() => code && qrPath(`${url || serverUrl()}/#code=${code.text}`), [code]);
  return (
    <div className={left ? 's3-pair' : 's3-pair over'} ref={easeIn}>
      <div className="s3-qr">
        {qr && <Qr {...qr} />}
        {!left && (
          <button type="button" className="btn ink" onClick={() => void ask()} autoFocus>
            {s.devices.another}
          </button>
        )}
      </div>
      <div>
        <h3>{say?.title ?? s.devices.pair}</h3>
        <p>{say?.help ?? s.devices.pairHelp}</p>
        <button
          type="button"
          className="s3-code num"
          title={s.devices.copyCode}
          autoFocus
          onClick={() => {
            void platform.copyText(shown);
            tell(s.devices.copied);
          }}
        >
          {shown || ' '}
          {code && <Icon name="copy" />}
        </button>
        <p className="num">{left ? s.devices.left(left) : s.devices.over}</p>
        <button type="button" className="btn" onClick={cancel}>
          {say?.cancel ?? s.settings.cancel}
        </button>
      </div>
    </div>
  );
}

/** The code becomes the device: the square shrinks into its place in the list. */
function land(row: HTMLElement, qr: HTMLElement, from: DOMRect): void {
  const icon = row.querySelector('.s3-ic')!;
  const to = icon.getBoundingClientRect();
  qr.className = 's3-qr s3-ghost';
  qr.style.cssText = `left:${from.left}px;top:${from.top}px;width:${from.width}px;height:${from.height}px`;
  document.body.append(qr);
  qr.animate([{ transform: 'none', opacity: 1 }, { opacity: 1, offset: 0.6 }, { transform: `translate(${to.left - from.left}px,${to.top - from.top}px) scale(${to.width / from.width})`, opacity: 0 }], { duration: 420, easing: EASE.move, fill: 'forwards' }).onfinish = () => qr.remove();
  icon.animate([{ opacity: 0 }, { opacity: 0, offset: 0.6 }, { opacity: 1 }], 460);
  for (const el of row.querySelectorAll('b, .s3-at, .btn')) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: MS.mid, delay: 260, fill: 'backwards' });
}

/** Which board this device is in and with which key. It is needed to change the address when the old one no longer answers. */
const SELF = 'task-board.self';
type Self = { instance_id: string; token_id: string };

/** This device: how it looks, where its board is and whether it is up to date. */
function Here({ rec }: { rec: unknown }) {
  const me = useMe();
  const machine = useStorage().data?.machine ?? s.devices.machine;
  const health = useQuery({ queryKey: ['health'], queryFn: () => api().health(), ...live });
  const [editing, edit] = useState(false);
  const self = me.data && { instance_id: me.data.instance_id, token_id: me.data.token_id };
  useEffect(() => {
    if (self) localStorage.setItem(SELF, JSON.stringify(self));
  }, [self?.token_id]);
  const move = async (address: string, code: string) => {
    if (!address || !code) return false;
    try {
      const saved = await pairAgain(address, code, self ?? (JSON.parse(localStorage.getItem(SELF) ?? '{"instance_id":"","token_id":""}') as Self));
      if (!saved) return tell(s.devices.otherBoard), false;
      tell(s.devices.sameBoard);
      platform.restart();
      edit(false);
      await connect(saved);
    } catch (error) {
      tell(error instanceof UnreachableError || error instanceof TypeError ? s.devices.silent : s.connect.wrong);
      return false;
    }
  };
  const there = health.data?.version;
  const order = there ? there.localeCompare(APP_VERSION, undefined, { numeric: true }) : 0;
  const looks = (x: Choice) => {
    choose(x);
    platform.theme(x);
    update(() => {});
  };
  return (
    <>
      <h3>{s.settings.at(here)}</h3>
      <ul className="s3-list">
        <li>
          <b>{s.devices.look}</b>
          <button type="button" className="s3-pick" aria-haspopup="menu" aria-label={`${s.devices.look}, ${s.devices.looks[choice()]}`} onClick={(e) => showMenu(e.currentTarget.getBoundingClientRect(), THEMES.map((x) => ({ name: s.devices.looks[x], on: x === choice(), run: () => looks(x) })), true)}>
            {s.devices.looks[choice()]}
            <Icon name="updown" />
          </button>
        </li>
        <HotkeyRow ask={rec} />
        {editing ? (
          <li>
            <Form label={s.devices.address} inputMode="url" defaultValue={serverUrl().replace(/^https:\/\//, '')} also={{ 'aria-label': s.connect.code, placeholder: s.connect.code, autoCapitalize: 'characters', className: 's3-short' }} save={move} cancel={() => edit(false)} />
          </li>
        ) : (
          <Row name={s.devices.server} small={serverUrl().replace(/^https?:\/\//, '')}>
            {platform.app && (
              <button type="button" className="btn" onClick={() => edit(true)}>
                {s.settings.change}
              </button>
            )}
          </Row>
        )}
        {editing && <li className="r5-tip">{s.devices.moveNote}</li>}
        <Row
          name={s.devices.version}
          small={there ? order === 0 ? s.devices.same(here, machine) : <span className="warn">{order < 0 ? s.devices.ahead(machine, there) : platform.app ? s.devices.behind(here, machine, there) : s.devices.reload(machine, there)}</span> : health.isError && s.devices.unknown}
        >
          <span className="s3-at num">{APP_VERSION}</span>
        </Row>
      </ul>
    </>
  );
}

function Devices({ ask, rec }: { ask: unknown; rec: unknown }) {
  const tokens = useQuery({ queryKey: ['tokens'], queryFn: () => api().tokens(), ...live });
  const me = useMe();
  /** The keys there were when the code was asked for: the next one is the new device. */
  const [known, setKnown] = useState<Set<string> | null>(null);
  const back = useRef('');
  const box = useRef<HTMLDivElement>(null);
  const square = useRef<{ el: HTMLElement; rect: DOMRect } | null>(null);
  const list = tokens.data?.filter((t) => !t.revoked_at) ?? [];
  const ready = !!tokens.data;
  // ⌘K can ask for the code right away.
  useEffect(() => {
    if (ask && ready) setKnown(new Set(tokens.data!.map((t) => t.id)));
  }, [ask, ready]);
  const made = known && list.find((t) => t.kind === 'device' && !known.has(t.id));

  useLayoutEffect(() => {
    if (!made) return;
    const el = box.current!.querySelector<HTMLElement>('.s3-qr');
    if (el) square.current = { el: el.cloneNode(true) as HTMLElement, rect: el.getBoundingClientRect() };
    back.current = made.id;
    setKnown(null);
    tell(s.devices.paired(made.name));
  }, [made]);
  useLayoutEffect(() => {
    const from = square.current;
    if (known || !from) return;
    square.current = null;
    const row = box.current!.querySelector<HTMLElement>(`[data-dev="${back.current}"]`);
    row?.scrollIntoView({ block: 'nearest' });
    if (row && !reduced()) land(row, from.el, from.rect);
    box.current!.querySelector<HTMLElement>('.s3-add button')?.focus({ preventScroll: true });
  }, [known]);

  const own = <Here rec={rec} />;
  // Without the server, this device can still be pointed at another address.
  if (!tokens.data || !me.data)
    return tokens.isError || me.isError ? (
      <>
        <Away />
        {own}
      </>
    ) : null;

  const remove = async (t: TokenInfo, row: HTMLElement) => {
    const sent = api().revokeToken(t.id);
    sent.catch(() => {});
    if (!quiet()) await unroll(row, false);
    try {
      await sent;
    } catch (error) {
      for (const a of row.getAnimations()) a.cancel();
      return wrong(error);
    }
    putToken({ ...t, revoked_at: new Date().toISOString() });
    tell(s.devices.removed(t.name), s.app.undo, () => {
      back.current = t.id;
      api().restoreToken(t.id).then(putToken, wrong);
    });
  };
  const row = (t: TokenInfo) => {
    const mine = t.id === me.data.token_id;
    return (
      <li
        key={t.id}
        data-dev={t.id}
        ref={(el) => {
          if (!el || back.current !== t.id || square.current) return;
          back.current = '';
          ease(el);
        }}
      >
        <span className="s3-ic">
          <Icon name={kindOf(t)} />
        </span>
        <b>{t.name}</b>
        <span className="s3-at">{mine ? s.settings.now : usedAt(t)}</span>
        {!mine && (
          <button type="button" className="btn" aria-label={s.devices.removeName(t.name)} onClick={(e) => void remove(t, e.currentTarget.closest('li')!)}>
            {s.devices.remove}
          </button>
        )}
      </li>
    );
  };
  const agents = list.filter((t) => t.kind !== 'device');
  return (
    <div ref={box}>
      {known ? (
        <Pair
          cancel={() => {
            setKnown(null);
            requestAnimationFrame(() => box.current?.querySelector<HTMLElement>('.s3-add button')?.focus());
          }}
        />
      ) : (
        <>
          <h3>{s.devices.title}</h3>
          <ul className="s3-list">
            {list.filter((t) => t.kind === 'device').map(row)}
            <li className="s3-add">
              <button type="button" onClick={() => setKnown(new Set(tokens.data.map((t) => t.id)))}>
                <span className="s3-ic">
                  <Icon name="plus" />
                </span>
                {s.devices.add}
              </button>
            </li>
          </ul>
          {agents.length > 0 && (
            <>
              <h3>{s.devices.agents}</h3>
              <ul className="s3-list">{agents.map(row)}</ul>
              <p className="s3-note">{s.devices.agentsNote}</p>
            </>
          )}
          {own}
        </>
      )}
    </div>
  );
}

// Connections

function Links() {
  const overview = useQuery({ queryKey: ['collectors'], queryFn: () => api().overview(), ...live });
  const collectors = overview.data?.collectors;
  return (
    <>
      <h3>{s.links.jira}</h3>
      <JiraLink tell={tell} />
      <h3>{s.links.repos}</h3>
      {collectors ? (
        <ul className="s3-list">
          {collectors.map((c) => (
            <li key={c.machine}>
              <span className="s3-ic">
                <Icon name="disk" />
              </span>
              <div className="s3-two">
                <b>{s.links.folders(c.machine)}</b>
                <small>{s.links.foldersHelp}</small>
              </div>
              <span className={c.late ? 's3-at warn' : 's3-at'}>{s.settings.at(atTime(c.at))}</span>
            </li>
          ))}
          {!collectors.length && (
            <li>
              <b className="s3-wide">{s.links.noFolders}</b>
            </li>
          )}
        </ul>
      ) : (
        overview.isError && <Away />
      )}
    </>
  );
}

// Storage

const MB = 1e6;
type Limit = 'video' | 'image' | 'html' | 'storageWarning';
const CHOICES: [Limit, number[]][] = [
  ['video', [100 * MB, 200 * MB, 500 * MB, 1000 * MB]],
  ['image', [10 * MB, 25 * MB, 50 * MB]],
  ['html', [1 * MB, 2 * MB, 5 * MB]],
  ['storageWarning', [10_000 * MB, 20_000 * MB, 50_000 * MB, 100_000 * MB]],
];

function Disk({ look }: { look: string | undefined }) {
  const storage = useStorage();
  const me = useMe();
  const ready = !!storage.data && !!me.data;
  const box = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const row = ready && look && box.current!.querySelector(`[data-k="${look === 'file' ? 'video' : look}"]`);
    if (!row) return;
    row.scrollIntoView({ block: 'center' });
    row.classList.add('look');
    const timer = setTimeout(() => row.classList.remove('look'), 1600);
    return () => clearTimeout(timer);
  }, [ready, look]);
  if (!storage.data || !me.data) return storage.isError || me.isError ? <Away /> : null;

  const { bytes, projects, heavy, free, machine } = storage.data;
  const { limits } = me.data;
  const top = projects.filter((p) => viewOf(p.id)).slice(0, 4);
  const rest = bytes - top.reduce((sum, p) => sum + p.bytes, 0);
  const set = (key: Limit, value: number) =>
    void api()
      .setLimits({ [key]: value })
      .then((next: UploadLimits) => details.setQueryData(['me'], { ...me.data, limits: next }), wrong);
  return (
    <>
      <div className="s3-hero">
        <h2 className={bytes > limits.storageWarning ? 'num warn' : 'num'}>{s.disk.used(bytes ? sizeText(bytes) : '0', sizeText(limits.storageWarning))}</h2>
        <div className="s3-bar" aria-hidden="true">
          {top.map((p, i) => (
            <i key={p.id} style={{ width: `${(p.bytes / Math.max(bytes, limits.storageWarning)) * 100}%`, opacity: 1 - i * 0.2 }} />
          ))}
        </div>
        <p>{s.disk.free(sizeText(free), machine)}</p>
      </div>
      {top.length > 0 && (
        <ul className="s3-list s3-use">
          {top.map((p) => (
            <li key={p.id}>
              <Logo project={viewOf(p.id)!.project} size={20} />
              <b>{nameOf(p.id)}</b>
              <span className="s3-at num">{sizeText(p.bytes)}</span>
            </li>
          ))}
          {rest > 0 && (
            <li>
              <b className="s3-rest">{s.disk.rest}</b>
              <span className="s3-at num">{sizeText(rest)}</span>
            </li>
          )}
        </ul>
      )}
      {heavy.length > 0 && (
        <>
          <h3>{s.disk.heavy}</h3>
          <ul className="s3-list">
            {heavy.slice(0, 3).map((f) => (
              <li key={f.id}>
                <b>{f.name}</b>
                <span className="s3-at num">{s.disk.file(f.project_id ? nameOf(f.project_id) : '', sizeText(f.size))}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      <h3>{s.disk.limits}</h3>
      <ul className="s3-list" ref={box}>
        {CHOICES.map(([key, choices]) => (
          <li key={key} data-k={key}>
            <b>{s.disk.limit[key]}</b>
            <button type="button" className="s3-pick num" aria-haspopup="menu" aria-label={`${s.disk.limit[key]}: ${sizeText(limits[key])}`} onClick={(e) => showMenu(e.currentTarget.getBoundingClientRect(), choices.map((v) => ({ name: sizeText(v), on: v === limits[key], run: () => set(key, v) })), true)}>
              {sizeText(limits[key])}
              <Icon name="updown" />
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

// The window

/** `own`: the system already gives it a window. In a browser it floats over the board. */
export function Settings({ at, own = false }: { at: { tab: SettingsTab; look?: string | undefined }; own?: boolean }) {
  const { tab, look } = at;
  const box = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const first = useRef(true);
  const panes: Record<SettingsTab, ReactNode> = { devices: <Devices ask={look === 'pair' && at} rec={look === 'hotkey' && at} />, links: <Links />, copies: <Backup ask={look === 'now' && at} />, move: <Move look={look} />, disk: <Disk look={look} /> };

  const close = () => {
    if (own) return platform.window.close();
    const el = box.current!;
    if (!quiet()) {
      const ghost = el.cloneNode(true) as HTMLElement;
      ghost.inert = true;
      document.body.append(ghost);
      ghost.querySelector('.s3-body')!.scrollTop = body.current!.scrollTop;
      ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: MS.short, fill: 'forwards' }).onfinish = () => ghost.remove();
    }
    update(() => (S.settings = null));
  };
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    box.current!.querySelector<HTMLElement>('[aria-selected="true"]')!.focus({ preventScroll: true });
    if (own) return;
    if (!quiet()) box.current!.animate([{ opacity: 0, transform: 'translate(-50%, -50%) scale(.97)' }, { opacity: 1, transform: 'translate(-50%, -50%)' }], { duration: MS.mid, easing: EASE.out });
    // With a menu open, the key and the click are for the menu.
    const key = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === 'k' && (platform.os === 'mac' ? e.metaKey : e.ctrlKey) && !popupOpen() && S.mode === 'ready' && S.projects.length) {
        e.preventDefault();
        e.stopPropagation();
        return update(() => Object.assign(S, { settings: null, find: true }));
      }
      if (e.key !== 'Escape' || popupOpen() || (e.target as Element).closest?.('.s3-form, .s3-jira, .r5-paper')) return;
      e.stopPropagation();
      close();
    };
    const outside = (e: PointerEvent) => {
      if (!popupOpen() && !box.current!.contains(e.target as Node)) close();
    };
    document.addEventListener('keydown', key, true);
    document.addEventListener('pointerdown', outside, true);
    return () => {
      document.removeEventListener('keydown', key, true);
      document.removeEventListener('pointerdown', outside, true);
      (before?.isConnected && before !== document.body ? before : document.getElementById('search'))?.focus({ preventScroll: true });
    };
  }, []);
  useLayoutEffect(() => {
    if (!first.current) {
      body.current!.scrollTop = 0;
      if (!reduced()) body.current!.animate([{ opacity: 0 }, { opacity: 1 }], { duration: MS.short, easing: EASE.out });
    }
    first.current = false;
  }, [tab]);

  const drag = (e: React.PointerEvent<HTMLElement>) => {
    if (e.button || (e.target as Element).closest('button')) return;
    if (own) return platform.window.drag();
    const header = e.currentTarget;
    const el = box.current!;
    const [x = 0, y = 0] = el.style.translate.split(' ').map((n) => Number.parseFloat(n) || 0);
    const from = { x: e.clientX - x, y: e.clientY - y };
    header.setPointerCapture(e.pointerId);
    header.onpointermove = (m) => {
      // The header always stays where it can be taken again.
      const px = Math.min(Math.max(m.clientX, 8), innerWidth - 8) - from.x;
      const py = Math.min(Math.max(m.clientY, 8), innerHeight - 8) - from.y;
      el.style.translate = `${px}px ${py}px`;
    };
    header.onpointerup = header.onpointercancel = () => (header.onpointermove = null);
  };
  const go = (next: SettingsTab) => update(() => (S.settings = { tab: next }));
  return (
    <section className={own ? 'set3 own' : 'set3'} ref={box} {...(own ? {} : { role: 'dialog', 'aria-modal': true, 'aria-label': s.settings.title })}>
      <header onPointerDown={drag}>
        <b className="s3-title">{s.settings.tabs[tab]}</b>
        <button type="button" className="s3-x" aria-label={s.settings.close} onClick={close}>
          <Icon name="x" />
        </button>
      </header>
      <div
        className="s3-tabs"
        role="tablist"
        aria-label={s.settings.title}
        onKeyDown={(e) => {
          const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
          if (!step) return;
          e.preventDefault();
          const next = TABS.at((TABS.indexOf(tab) + step) % TABS.length)!;
          go(next);
          e.currentTarget.querySelector<HTMLElement>(`[data-tab="${next}"]`)!.focus();
        }}
      >
        {TABS.map((id) => (
          <button key={id} type="button" role="tab" id={`s3-${id}`} data-tab={id} aria-selected={id === tab} aria-controls="s3-body" tabIndex={id === tab ? 0 : -1} onClick={() => id !== tab && go(id)}>
            <Icon name={ICONS[id]} />
            <span>{s.settings.tabs[id]}</span>
          </button>
        ))}
      </div>
      <div className="s3-body" id="s3-body" role="tabpanel" aria-labelledby={`s3-${tab}`} tabIndex={-1} ref={body}>
        {S.mode !== 'start' && panes[tab]}
      </div>
      <Tell />
    </section>
  );
}
