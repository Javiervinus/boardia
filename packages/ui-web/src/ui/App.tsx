import { QueryClientProvider, useQuery } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useRef } from 'react';
import { centerOpen, keepFilter, openCenter } from '../center.ts';
import { onlyJira, viewOf, where } from '../derive.ts';
import { colWidth } from '../detail.ts';
import { Icon } from '../icons.tsx';
import { rove } from '../keys.ts';
import { platform } from '../platform/index.ts';
import { openSettings } from '../settings.ts';
import { reading, S, update, useBoard } from '../store.ts';
import { s } from '../strings/index.ts';
import { api, details, hideToast, linked } from '../sync.ts';
import { syncBar } from '../panel.ts';
import { syncLifeBar } from '../life.ts';
import { useKept } from '../password.ts';
import { Board, Ink } from './Board.tsx';
import { Away } from './Away.tsx';
import { Blank } from './Connect.tsx';
import { Detail } from './Detail.tsx';
import { useJiraRead } from './Jira.tsx';
import { Center } from './Center.tsx';
import { Popups } from './Popups.tsx';
import { Project } from './Project.tsx';
import { Settings } from './Settings.tsx';
import { here } from './SettingsParts.tsx';
import { LifePage } from './Life.tsx';
import { Picked, Side } from './Side.tsx';
import { Chosen } from './Sort.tsx';
import { Status } from './Status.tsx';

const VIEWS = ['home', 'board'] as const;

/** The field in the bar only opens the panel, which grows out of it. The first letter goes along. */
const fieldDown = (e: React.PointerEvent) => {
  if (e.button || centerOpen()) return;
  e.preventDefault();
  openCenter('find', { src: 'field', click: true });
};
const fieldClick = (e: React.MouseEvent) => {
  e.preventDefault();
  if (!S.center) openCenter('find', { src: 'field', click: true });
};
const fieldKey = (e: React.KeyboardEvent) => {
  if (e.metaKey || e.ctrlKey || e.altKey || e.nativeEvent.isComposing) return;
  const letter = e.key.length === 1 && e.key !== ' ' ? e.key : '';
  if (!letter && !['Enter', ' ', 'ArrowDown'].includes(e.key)) return;
  e.preventDefault();
  e.stopPropagation();
  openCenter('find', { src: 'field', q: letter });
};

function Toolbar() {
  const at = where();
  useEffect(keepFilter, [at, S.q, S.filter]);
  return (
    <div id="toolbar">
      <div className="seg" id="views" data-at={S.view} role="tablist" aria-label={s.app.views}>
        <span className="thumb" />
        {VIEWS.map((view) => (
          <button key={view} type="button" role="tab" data-view={view} aria-selected={S.view === view}>
            {s.app[view]}
          </button>
        ))}
      </div>
      <Picked />
      <span className="grow" />
      <button type="button" className="flip" id="subs" aria-pressed={S.subs} hidden={at !== 'board'}>
        <Icon name="sub" />
        {s.app.subtasks}
      </button>
      <label className="search" onPointerDown={fieldDown} onClick={fieldClick}>
        <span className="ic">
          <Icon name="search" />
        </span>
        <input id="search" type="text" readOnly placeholder={s.app.search} aria-label={s.center.opener} aria-haspopup="dialog" autoComplete="off" spellCheck={false} value="" onKeyDown={fieldKey} />
        <kbd className="cx-hint" aria-hidden="true" />
      </label>
      <button type="button" className="tool" id="add" aria-label={s.app.newTask} title={s.app.newTask} aria-disabled={reading()}>
        <Icon name="plus" />
      </button>
    </div>
  );
}

/** Always in the same corner. A dot says when the backup needs him. */
function Entry() {
  const ready = S.mode === 'ready' && linked();
  const backups = useQuery({ queryKey: ['backups'], queryFn: () => api().backupState(), enabled: ready, refetchInterval: 60_000, refetchOnWindowFocus: true });
  const me = useQuery({ queryKey: ['me'], queryFn: () => api().me(), enabled: ready && !!platform.passwords, staleTime: 60_000 });
  const kept = useKept(me.data?.instance_id);
  const b = backups.data;
  const alert = !b ? '' : b.on && !b.configured ? s.copies.lost : !b.on ? '' : b.error && !b.running ? s.copies.failedNight : kept.data && !b.kept ? s.copies.alert(here) : '';
  return (
    <button type="button" id="r5-set" className={alert ? 'due' : ''} title={alert || s.settings.keys(platform.os === 'mac')} aria-label={alert ? s.settings.alert(alert) : s.settings.title} onClick={() => openSettings(alert ? 'copies' : undefined)}>
      <Icon name="gear" />
      <span>{s.settings.title}</span>
      <i />
    </button>
  );
}

const Captions = () => (
  <div className="captions">
    <button type="button" tabIndex={-1} aria-label={s.app.minimize} onClick={platform.window.minimize}>
      <Icon name="min" />
    </button>
    <button type="button" tabIndex={-1} aria-label={s.app.maximize} onClick={platform.window.toggleMaximize}>
      <Icon name="max" />
    </button>
    <button type="button" tabIndex={-1} className="shut" aria-label={s.app.close} onClick={platform.window.close}>
      <Icon name="x" />
    </button>
  </div>
);

function Toast() {
  // It keeps its words while it goes, so it never fades out empty.
  const last = useRef(S.toast);
  if (S.toast) last.current = S.toast;
  const t = S.toast ?? last.current;
  return (
    <div id="toast" className={S.toast ? 'on' : ''} role="status">
      <span>{t?.text}</span>
      {t?.action && (
        <button
          type="button"
          onClick={() => {
            hideToast();
            t.run?.();
          }}
        >
          {t.action}
        </button>
      )}
    </div>
  );
}

/** In the app, the system gives the settings a window. */
export function SettingsWindow() {
  useBoard();
  return (
    <QueryClientProvider client={details}>
      {S.settings && linked() && <Settings at={S.settings} own />}
      <Popups />
    </QueryClientProvider>
  );
}

/** The page of what has no project yet. */
const sorts = () => S.pick.length === 1 && !S.page && viewOf(S.pick[0])?.project.is_inbox;

export function App() {
  useBoard();
  const at = where();
  useLayoutEffect(rove);
  useJiraRead();
  // The two checks of Jira in the menu bar of the Mac say what the board shows.
  useEffect(syncBar);
  // «Ocultar Vida» in the menu bar of the Mac says what the board shows.
  useEffect(syncLifeBar);
  useLayoutEffect(colWidth, [at]);
  useEffect(() => {
    addEventListener('resize', colWidth);
    return () => removeEventListener('resize', colWidth);
  }, []);
  const view = (name: typeof at) => (at === name ? 'view on' : 'view');
  return (
    <QueryClientProvider client={details}>
      <div id="window" data-at={at} className={`${S.offline ? 'r3-off' : ''}${S.sel.length ? ' choosing' : ''}`} inert={!!S.settings}>
        <Side />
        <Entry />
        <main id="main" className={S.open ? 'has-detail' : ''}>
          <Toolbar />
          <div id="views-host">
            <div id="home" className={view('home')}>
              <Ink />
            </div>
            <div id="board" className={view('board')} data-only={onlyJira() ? 'jira' : undefined}>
              <Board />
            </div>
            <div id="project" className={view('project') + (S.time ? ' r3-time' : '') + (sorts() ? ' sorts' : '')}>
              {at === 'project' && <Project />}
            </div>
            <div id="life" className={view('life')} aria-label={s.life.name}>
              {at === 'life' && <LifePage />}
            </div>
            <div id="blank" className={view('blank')}>
              {at === 'blank' && <Blank />}
            </div>
          </div>
          <Status />
          <div id="gutter" />
          <Detail />
          {S.sel.length > 0 && <Chosen />}
          <Toast />
        </main>
        {S.center && <Center key={S.center.n} />}
        {platform.app && platform.os !== 'mac' && <Captions />}
      </div>
      <div id="say" className="sr" aria-live="polite" />
      {S.settings && linked() && <Settings at={S.settings} />}
      <Popups />
      {platform.tray && <Away />}
    </QueryClientProvider>
  );
}
