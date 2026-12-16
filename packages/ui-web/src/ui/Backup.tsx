import { ApiError, UnreachableError, type BackupDisk, type BackupState, type BackupWeeks } from '@task-board/core';
import { EASE, MS } from '@task-board/tokens';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { unroll } from '../editor/Clash.tsx';
import { progressText, sizeText } from '../files.ts';
import { Icon } from '../icons.tsx';
import { showMenu } from '../menu.ts';
import { reduced } from '../motion.ts';
import { hold, inHand, keep, newPassword, useKept } from '../password.ts';
import { platform } from '../platform/index.ts';
import { s } from '../strings/index.ts';
import { api, details, reason } from '../sync.ts';
import { atTime, days as daysAgo } from '../words.ts';
import { copyPassword, PassCard, Sheet } from './Password.tsx';
import { Away, ease, Form, here, live, quiet, Row, takePassword, tell, useForget, useMe, useStorage, wrong } from './SettingsParts.tsx';

const HOURS = [1, 3, 5, 13, 20, 23];
const WEEKS: BackupWeeks[] = [2, 6, 26];
const put = (next: BackupState): BackupState => details.setQueryData<BackupState>(['backups'], next)!;
const patch = async (change: Parameters<ReturnType<typeof api>['patchBackups']>[0]): Promise<BackupState> => put(await api().patchBackups(change));
const refresh = () => details.invalidateQueries({ queryKey: ['backups'] });
/** He has it somewhere else too. */
export const markKept = (): void => void patch({ kept: true }).catch(wrong);

const shift = (d: Date, n: number): Date => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

/** Each bar is a day he can go back to: the weeks, and then the last seven days. An empty one has no copy. */
function Strip({ copies, weeks, today, miss }: { copies: string[]; weeks: number; today: number | null; miss: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const was = useRef<{ weeks: number; bars: Map<string, DOMRect> } | null>(null);
  // With more or fewer weeks, each bar goes to its new place.
  useLayoutEffect(() => {
    const spans = [...box.current!.querySelectorAll<HTMLElement>('span')];
    const bars = new Map(spans.map((el) => [el.dataset.d!, el.firstElementChild!.getBoundingClientRect()]));
    const old = was.current;
    was.current = { weeks, bars };
    if (!old || old.weeks === weeks || reduced()) return;
    for (const el of spans) {
      const a = old.bars.get(el.dataset.d!);
      const b = bars.get(el.dataset.d!)!;
      el.firstElementChild!.animate(a ? [{ transform: `translateX(${a.left - b.left}px) scaleX(${a.width / b.width})`, transformOrigin: '0 0' }, { transform: 'none', transformOrigin: '0 0' }] : [{ opacity: 0, transform: 'scaleX(.4)' }, { opacity: 1, transform: 'none' }], { duration: MS.long, easing: EASE.move });
      el.lastElementChild!.animate([{ opacity: 0 }, { opacity: 1 }], { duration: MS.long });
    }
  });
  const now = new Date();
  const made = copies.map((x) => new Date(x));
  const find = (from: number, to: number) => made.find((d) => d >= shift(now, from) && d < shift(now, to));
  const long = weeks > 6;
  let month = -1;
  const older = Array.from({ length: weeks }, (_, i) => {
    const w = weeks - i;
    const copy = find(-6 - 7 * w, 1 - 7 * w);
    const day = copy ?? shift(now, -7 * w);
    const label = !long ? s.date.brief(day) : day.getMonth() === month ? '' : s.date.month(day);
    month = day.getMonth();
    return { key: `w${w}`, on: !!copy, label, title: s.date.long(day) };
  });
  const last = [6, 5, 4, 3, 2, 1, 0].map((n) => {
    const day = shift(now, -n);
    return { key: `d${n}`, on: !!find(-n, 1 - n), label: n ? s.copies.dayNames[day.getDay()]! : s.copies.today, title: n ? s.copies.day(day) : s.settings.at(s.copies.today) };
  });
  const bar = ({ key, on, label, title }: (typeof last)[number]) => {
    const is = key === 'd0';
    return (
      <span key={key} data-d={key} title={title} className={`${key[0] === 'w' ? 'w' : ''} ${is ? 't' : ''} ${is && miss && !on ? 'miss' : ''}`}>
        <i>
          <u style={{ transform: `scaleY(${is && today !== null ? today : on ? 1 : 0})` }} />
        </i>
        <em>{label}</em>
      </span>
    );
  };
  const count = (list: typeof last) => list.filter((x) => x.on).length;
  return (
    <div ref={box} className={long ? 'r5-strip long' : 'r5-strip'} role="img" aria-label={s.copies.strip(count(older), count(last), miss && !last[6]!.on)}>
      {older.map(bar)}
      <b />
      {last.map(bar)}
    </div>
  );
}

type Own = 'folder' | 'ssh';

/** Where the copies go: the disks it found, the places used before, a folder or another server. */
function Where({ b, disks, pick, machine, use }: { b: BackupState; disks: BackupDisk[]; pick: string; machine: string; use: (address: string) => Promise<void> }) {
  const [form, setForm] = useState<Own | null>(null);
  const [trying, setTrying] = useState('');
  const [bad, setBad] = useState<{ id: string; text: string } | null>(null);
  const now = b.places.find((p) => p.on)?.address ?? pick;
  const found = [
    ...disks.map((d) => ({ id: d.address, name: d.name, small: s.copies.disk(machine, sizeText(d.free)) })),
    ...b.places.filter((p) => !disks.some((d) => d.address === p.address)).map((p) => ({ id: p.address, name: p.name, small: p.on ? s.copies.inUse : s.copies.usedBefore })),
  ];
  const own: { id: Own; name: string; small: string }[] = [
    { id: 'folder', name: s.copies.folder(machine), small: s.copies.folderHelp },
    { id: 'ssh', name: s.copies.server, small: s.copies.serverHelp(machine) },
  ];
  const take = async (id: string, address: string): Promise<boolean> => {
    setTrying(id);
    setBad(null);
    try {
      await use(address);
      return true;
    } catch (error) {
      setBad({ id, text: reason(error) });
      return false;
    } finally {
      setTrying('');
    }
  };
  const all = [...found, ...own];
  const on = form ?? now;
  const stop = all.some((x) => x.id === on) ? on : all[0]!.id;
  return (
    <li className="r5-where" ref={(el) => void (el && !quiet() && unroll(el, true))}>
      <div
        role="radiogroup"
        aria-label={s.copies.where}
        onKeyDown={(e) => {
          const step = { ArrowUp: -1, ArrowDown: 1 }[e.key];
          const radio = (e.target as Element).closest('[role="radio"]');
          if (!step || !radio) return;
          e.preventDefault();
          const list = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')];
          list.at((list.indexOf(radio as HTMLElement) + step) % list.length)!.focus();
        }}
      >
        {all.map(({ id, name, small }) => {
          const mine = id === 'folder' || id === 'ssh';
          return (
            <div className="r5-op" key={id}>
              <button
                type="button"
                role="radio"
                aria-checked={id === on}
                tabIndex={id === stop ? 0 : -1}
                autoFocus={id === stop}
                disabled={!!trying}
                onClick={() => {
                  setBad(null);
                  setForm(mine ? id : null);
                  if (!mine) void take(id, id);
                }}
              >
                <i />
                <span className="s3-two">
                  <b>{name}</b>
                  <small className={id === 'folder' && form === id ? 'warn' : ''}>{trying === id && !mine ? s.copies.trying : small}</small>
                </span>
              </button>
              {mine && form === id && <Form key={id} label={id === 'ssh' ? s.copies.serverLabel : s.copies.folderLabel} placeholder={id === 'ssh' ? s.copies.serverHint : s.copies.folderHint} aria-invalid={bad?.id === id} aria-describedby="r5-bad" go={s.copies.use} doing={s.copies.trying} save={async (value) => !!value && take(id, value)} />}
              {(form === id || bad?.id === id) && (
                <p className="r5-wrong warn" id="r5-bad" role="status">
                  {bad?.id === id && bad.text}
                </p>
              )}
            </div>
          );
        })}
      </div>
    </li>
  );
}

export function Backup({ ask }: { ask: unknown }) {
  const me = useMe();
  const board = me.data?.instance_id;
  const kept = useKept(board);
  const machine = useStorage().data?.machine ?? '';
  const [busy, setBusy] = useState(false);
  /** From the click until the board says the first copy is on its way. */
  const [starting, setStarting] = useState<'asked' | 'sent' | null>(null);
  const [born, setBorn] = useState(false);
  const [where, setWhere] = useState(false);
  const [picked, setPicked] = useState<BackupDisk | null>(null);
  const [card, setCard] = useState(false);
  const [seen, setSeen] = useState(false);
  const [edit, setEdit] = useState<'new' | 'mine' | null>(null);
  const [short, setShort] = useState('');
  const [sheet, setSheet] = useState(false);
  /** Only in a browser: the words are ready, and the backup waits until he has them. */
  const [draft, setDraft] = useState(false);
  const [off, setOff] = useState(false);
  const hero = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  useForget();

  const state = useQuery({ queryKey: ['backups'], queryFn: () => api().backupState(), refetchInterval: (q) => (busy || starting || q.state.data?.running ? 250 : 10_000), ...live });
  const places = useQuery({ queryKey: ['disks'], queryFn: () => api().backupDisks(), ...live });
  const b = state.data;
  const disks = places.data?.disks ?? [];
  const pick = picked ?? disks[0] ?? null;
  const doing = busy || !!b?.running;
  const first = !!starting || (!!b?.running && b.on && !b.last_ok_at);

  const began = !!b && !!(b.running || b.last_ok_at || b.error);
  useEffect(() => {
    if (starting === 'sent' && began) setStarting(null);
  }, [starting, began]);
  const was = useRef({ first, doing });
  useEffect(() => {
    if (was.current.first && !first && b?.last_ok_at) setBorn(true);
    if (was.current.doing && !doing) ease(hero.current);
    was.current = { first, doing };
  }, [first, doing]);
  const able = !!b?.on && b.configured;
  useEffect(() => {
    if (ask && able && !doing) void copyNow();
  }, [ask, able]);

  const copyNow = async () => {
    setBusy(true);
    setBorn(false);
    // The state keeps why it failed and says it above.
    const failed = await api().createBackup().then(() => null, (error: unknown) => error);
    await refresh();
    setBusy(false);
    if (failed instanceof UnreachableError) wrong(failed);
  };
  if (!b || !board || (platform.passwords && kept.data === undefined)) return state.isError || me.isError ? <Away /> : null;

  const focus = (what: string) => requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(what)?.focus());
  const place = b.places.find((p) => p.on);
  const has = platform.passwords ? !!kept.data : !!inHand();

  const turnOn = async (ready = false) => {
    setWhere(false);
    try {
      if (b.passphrase) {
        if (!b.configured && pick) put(await api().setBackupPlace(pick.address));
        await patch({ on: true });
        ease(hero.current);
        return tell(s.copies.isOn);
      }
      if (!platform.passwords && !ready) {
        hold(inHand() || (await newPassword()));
        setSeen(true);
        return setDraft(true);
      }
      setStarting('asked');
      // A board that came back from a copy goes on with the password this device already keeps.
      hold(inHand() || (kept.data && (await platform.passwords!.read(board))) || (await newPassword()));
      setSeen(true);
      const text = inHand();
      if (!b.configured) put(await api().setBackupPlace(pick!.address));
      // First here: if something fails later, nothing is closed with words that nobody has.
      await keep(board, text).catch(() => {
        throw new ApiError(422, 'backup_passphrase', s.copies.notSaved(here));
      });
      await api().setPassphrase({ passphrase: text });
      await patch({ on: true, ...(platform.passwords ? {} : { kept: true }) });
      setDraft(false);
      setStarting('sent');
    } catch (error) {
      setStarting(null);
      wrong(error);
      void refresh();
    }
  };
  const turnOff = () => {
    setOff(true);
    const done = async () => {
      try {
        await patch({ on: false });
        setWhere(false);
        setCard(false);
        ease(hero.current);
        tell(s.copies.isOff, s.app.undo, () => void patch({ on: true }).catch(wrong));
      } catch (error) {
        wrong(error);
      }
      setOff(false);
    };
    setTimeout(() => void done(), quiet() ? 0 : MS.mid);
  };
  const use = async (address: string) => {
    const disk = disks.find((d) => d.address === address);
    // Before the first copy, a found disk is only a choice. It is tried when the backup is turned on.
    if (disk && !b.passphrase && !b.configured) setPicked(disk);
    else {
      const had = b.on && b.configured;
      put(await api().setBackupPlace(address));
      void places.refetch();
      tell(had ? s.copies.moved : s.copies.works);
    }
    setWhere(false);
    focus('.r5-at .btn');
  };
  const setWeeks = (weeks: BackupWeeks) =>
    void patch({ weeks }).then(() => {
      if (weeks < b.weeks) tell(s.copies.fewer, s.app.undo, () => void patch({ weeks: b.weeks }).catch(wrong));
    }, wrong);
  const setHour = (hour: number) => void patch({ hour }).then(() => tell(s.copies.next(hour)), wrong);

  const copy = async () => {
    const text = inHand() || (await takePassword(board));
    if (!text || !(await copyPassword(text))) return;
    if (draft) return void turnOn(true);
    setCard(true);
    if (!b.kept) markKept();
  };
  const print = async () => {
    if (inHand() || (await takePassword(board))) setSheet(true);
  };
  const see = async () => {
    if (!inHand() && !(await takePassword(board))) return;
    setCard(true);
    setSeen(true);
    focus('.r5-pass .btn');
  };
  const hide = () => {
    setCard(false);
    setSeen(false);
    if (platform.passwords) hold('');
    focus('.r5-see');
  };
  const paper = sheet && inHand() && (
    <Sheet
      text={inHand()}
      place={place?.address ?? pick?.address}
      close={(printed) => {
        setSheet(false);
        if (!printed) return;
        if (draft) return void turnOn(true);
        setCard(true);
        if (!b.kept) markKept();
      }}
    />
  );

  const at = place ? place.name : !b.passphrase && pick ? pick.name : '';
  const free = place ? places.data?.free : pick?.free;
  const placeRows = (
    <>
      <li className="r5-at">
        <div className="s3-two">
          <b>{s.copies.where}</b>
          <small className={at ? '' : 'warn'}>{at ? `${at}${free ? `, ${s.copies.free(sizeText(free))}` : ''}` : s.copies.choose}</small>
        </div>
        <button type="button" className="btn" aria-expanded={where} disabled={doing} onClick={() => setWhere(!where)}>
          {where ? s.copies.shut : s.settings.change}
        </button>
      </li>
      {where && <Where b={b} disks={disks} pick={pick?.address ?? ''} machine={machine} use={use} />}
    </>
  );

  if (draft && !starting)
    return (
      <div ref={root}>
        <div className="s3-hero">
          <h2>{s.copies.before}</h2>
          <p>{s.copies.beforeHelp}</p>
        </div>
        <PassCard enter seen help={s.copies.alone} copy={() => void copy()} print={() => void print()}>
          <button type="button" className="btn r5-hide" onClick={() => (setDraft(false), hold(''))}>
            {s.settings.cancel}
          </button>
        </PassCard>
        {paper}
      </div>
    );

  if (!first && (!b.on || !b.configured)) {
    const lost = b.on && !b.configured;
    const [title, help] = lost ? [s.copies.lost, s.copies.lostHelp] : b.copies.length ? [s.copies.off, s.copies.left(b.copies.length, b.last_ok_at ? atTime(b.last_ok_at) : '')] : [s.copies.none, s.copies.noneHelp(machine)];
    return (
      <div ref={root}>
        <div className="s3-hero" ref={hero}>
          <h2>{title}</h2>
          <p>{help}</p>
        </div>
        <ul className="s3-list r5-facts">
          <Row name={s.copies.what} small={s.copies.whatHelp} />
          {placeRows}
          <Row name={s.copies.when} small={s.copies.whenHelp(b.hour)} />
          <Row name={s.copies.who} small={b.passphrase || has ? s.copies.whoSame : s.copies.whoNew} />
        </ul>
        <div className="s3-acts r5-go">
          <button type="button" className="btn ink" disabled={!place && !pick} onClick={() => void turnOn()}>
            {lost ? s.copies.goOn : s.copies.turnOn}
          </button>
          {!b.passphrase && <span>{s.copies.weighs(sizeText(b.size))}</span>}
        </div>
      </div>
    );
  }

  const bad = !doing && !first && !!b.error;
  const tried = b.last_try_at ? new Date(b.last_try_at) : null;
  const night = !!tried && daysAgo(b.last_try_at!) === 0 && tried.getHours() < 6;
  const fresh = !!b.last_ok_at && Date.now() - Date.parse(b.last_ok_at) < 120_000;
  const { done, total } = b.running ?? { done: 0, total: 0 };
  const head = first ? s.copies.firstDoing : doing ? s.copies.doing : bad ? (night ? s.copies.failedNight : s.copies.failed) : born ? s.copies.born : b.last_ok_at ? s.copies.last(fresh ? s.copies.justNow : atTime(b.last_ok_at)) : s.copies.yet;
  const help = first
    ? s.copies.goAhead(total ? progressText(done, total) : s.copies.looking)
    : doing
      ? total
        ? s.copies.onlyNew(progressText(done, total))
        : s.copies.looking
      : bad
        ? `${b.error}${b.last_ok_at ? ` ${s.copies.lastGood(atTime(b.last_ok_at))}` : ''}`
        : born
          ? s.copies.bornHelp(new Date().getHours() < b.hour, b.hour)
          : b.last_ok_at
            ? s.copies.good
            : s.copies.firstHelp;
  const alone = has && !b.kept;
  const open = first || card || edit === 'new' || alone;
  return (
    <div ref={root}>
      <div className={bad ? 's3-hero bad' : 's3-hero'} ref={hero}>
        <h2>{head}</h2>
        <p className="num">{help}</p>
      </div>
      <Strip copies={b.copies} weeks={b.weeks} today={doing || first ? (total ? Math.min(1, done / total) : 0) : null} miss={bad} />
      {!first && !born && (
        <div className="s3-acts">
          <button type="button" className="btn ink" disabled={doing} onClick={() => void copyNow()}>
            {bad ? s.copies.retry : s.copies.now}
          </button>
        </div>
      )}
      {edit === 'new' ? (
        <section className="r5-pass">
          <h3>{s.copies.change}</h3>
          <Form
            key="new"
            label={s.copies.newLabel}
            placeholder={s.copies.newHint}
            aria-invalid={!!short}
            aria-describedby="r5-short"
            cancel={() => (setEdit(null), setShort(''))}
            save={async (passphrase) => {
              if (passphrase.length < 12) return setShort(s.copies.short), false;
              setShort('');
              const current = inHand() || (await takePassword(board));
              if (!current) return false;
              // First the board: until it answers, the old one is still the good one and stays here.
              await api().setPassphrase({ passphrase, current });
              hold(passphrase);
              await keep(board, passphrase).then(() => tell(s.copies.changed), () => tell(s.copies.notSaved(here)));
              setEdit(null);
              setCard(true);
              setSeen(true);
              await refresh();
            }}
          />
          <p id="r5-short" className={short ? 'warn' : ''} role="status">
            {short || s.copies.changeHelp}
          </p>
        </section>
      ) : (
        open && (
          <PassCard enter={first} strong={!b.kept} seen={seen} help={platform.passwords ? (b.kept ? s.copies.safe(here) : s.copies.onlyHere(here)) : s.copies.alone} copy={() => void copy()} print={() => void print()}>
            {!seen && (
              <button type="button" className="btn" onClick={() => void see()}>
                {s.copies.see}
              </button>
            )}
            {!first && (
              <button type="button" className="btn" disabled={doing} onClick={() => setEdit('new')}>
                {s.settings.change}
              </button>
            )}
            {!first && (b.kept || seen) && (
              <button type="button" className="btn r5-hide" onClick={b.kept ? hide : () => setSeen(false)}>
                {s.copies.hide}
              </button>
            )}
          </PassCard>
        )
      )}
      {!first && (
        <>
          <ul className="s3-list r5-conf" ref={(el) => void (el && born && ease(el, 8, MS.long))}>
            <li>
              <b className="s3-wide" id="r5-n">
                {s.copies.daily}
              </b>
              <button type="button" className="r5-sw" role="switch" aria-checked={!off} aria-labelledby="r5-n" disabled={off} onClick={turnOff}>
                <i />
              </button>
            </li>
            {placeRows}
            <Row name={s.copies.hour} small={s.copies.hourHelp(machine)}>
              <button type="button" className="s3-pick num" aria-haspopup="menu" aria-label={`${s.copies.hour}, ${s.copies.clock(b.hour)}`} onClick={(e) => showMenu(e.currentTarget.getBoundingClientRect(), [...new Set([...HOURS, b.hour])].sort((x, y) => x - y).map((h) => ({ name: s.copies.clock(h), on: h === b.hour, run: () => setHour(h) })), true)}>
                {s.copies.clock(b.hour)}
                <Icon name="updown" />
              </button>
            </Row>
            <Row name={s.copies.howLong} small={s.copies.howLongHelp}>
              <button type="button" className="s3-pick num" aria-haspopup="menu" aria-label={`${s.copies.howLong}, ${s.copies.weeks[b.weeks]}`} onClick={(e) => showMenu(e.currentTarget.getBoundingClientRect(), WEEKS.map((w) => ({ name: s.copies.weeks[w], on: w === b.weeks, run: () => w !== b.weeks && setWeeks(w) })), true)}>
                {s.copies.weeks[b.weeks]}
                <Icon name="updown" />
              </button>
            </Row>
            {!open &&
              (has ? (
                <Row name={s.copies.password} small={platform.passwords ? s.copies.keptIn(here) : s.copies.inBrowser}>
                  <button type="button" className="btn r5-see" onClick={() => void see()}>
                    {s.copies.see}
                  </button>
                </Row>
              ) : edit === 'mine' ? (
                <li>
                  <MyPassword board={board} done={() => setEdit(null)} cancel={() => setEdit(null)} />
                </li>
              ) : (
                <Row name={s.copies.password} small={platform.passwords ? s.copies.missing(here) : s.copies.inBrowser}>
                  <button type="button" className="btn" onClick={() => setEdit('mine')}>
                    {s.copies.writeIt}
                  </button>
                </Row>
              ))}
          </ul>
          <p className="s3-note">{s.copies.note(machine)}</p>
        </>
      )}
      {paper}
    </div>
  );
}

/** He writes the one he has. It is checked, and this device keeps it. */
export function MyPassword({ board, done, cancel }: { board: string; done: (text: string) => void; cancel: () => void }) {
  return (
    <Form
      label={s.copies.mineLabel}
      type="password"
      placeholder={s.copies.mineHint}
      cancel={cancel}
      save={async (text) => {
        if (!text) return false;
        await api().checkPassphrase(text);
        await keep(board, text).then(
          () => tell(platform.passwords ? s.copies.right(here) : s.copies.rightOnly),
          () => tell(s.copies.notSaved(here)),
        );
        if (!platform.passwords) hold(text);
        markKept();
        done(text);
      }}
    />
  );
}
