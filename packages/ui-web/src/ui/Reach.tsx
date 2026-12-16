import { ApiError, type AddressProblem, type HomeInfo } from '@task-board/core';
import { EASE, MS } from '@task-board/tokens';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Icon } from '../icons.tsx';
import { reduced } from '../motion.ts';
import { platform } from '../platform/index.ts';
import { localPort, seers, serveCommand, type Seers } from '../reach.ts';
import { openSettings } from '../settings.ts';
import { s } from '../strings/index.ts';
import { api, details, reason, serverUrl } from '../sync.ts';
import { Far } from './Far.tsx';
import { Logos } from './Pieces.tsx';
import { ease, live, Row, tell, useMe, wrong } from './SettingsParts.tsx';

const LOOK_EVERY = 5_000;
const LOOK_FOR = 15 * 60_000;
const HTTPS = 'https://login.tailscale.com/admin/dns';
/** After the request to his agent, the app looks for the address by itself until then. It goes on in another tab. */
let until = 0;

const problem = (error: unknown): AddressProblem | null => (error instanceof ApiError && error.code === 'home_address' ? (error.details as AddressProblem) : null);
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The computer and a line to his devices. The line is whole only when they can get in. */
function Drawing({ on, fresh, me, who }: { on: boolean; fresh: boolean; me: string; who: Seers | undefined }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!fresh || reduced()) return;
    box.current!.querySelector('s u')?.animate([{ transform: 'scaleX(0)' }, { transform: 'none' }], { duration: MS.long, easing: EASE.move });
    box.current!.querySelectorAll('figure:last-child em').forEach((x, i) => x.animate([{ opacity: 0.4 }, { opacity: 1 }], { duration: MS.mid, delay: 200 + 50 * i, easing: EASE.out, fill: 'backwards' }));
  }, [fresh]);
  const kinds = who?.kinds.length ? who.kinds : (['phone', 'agent'] as const);
  return (
    <div ref={box} className={on ? 'r5-two r6-reach on' : 'r5-two r6-reach'} role="img" aria-label={on ? s.reach.seen : s.reach.only(me)}>
      <figure className="full">
        <Logos />
        <i />
        <figcaption>
          <b>{capital(me)}</b>
          <small>{s.reach.lives}</small>
        </figcaption>
      </figure>
      <div className="r5-way">
        <s>
          <u />
        </s>
      </div>
      <figure>
        <p>
          {kinds.map((kind) => (
            <em key={kind}>
              <Icon name={kind} />
              {kind === 'agent' && who && who.agents > 1 && <u>{who.agents}</u>}
            </em>
          ))}
        </p>
        <figcaption>
          <b>{s.reach.yours}</b>
          <small>{on ? s.reach.see : s.reach.notYet}</small>
        </figcaption>
      </figure>
    </div>
  );
}

/**
 * Who sees the board. Only here: one button makes it seen inside Tailscale. When the app cannot, it says why and
 * writes the request for his agent, and then looks for the address by itself. The command and the address by hand
 * are the last resort.
 */
export function Reach({ home }: { home: HomeInfo }) {
  const me = useMe();
  const tokens = useQuery({ queryKey: ['tokens'], queryFn: () => api().tokens(), ...live, enabled: !!me.data?.owner });
  const port = localPort(serverUrl());
  // «esta Mac» when the board lives on this computer; its name when it lives on another one.
  const at = port ? s.here[platform.os] : home.name;
  const atShe = port ? s.hereShe[platform.os] : home.name;
  const command = serveCommand(port ?? '4630');
  const who = tokens.data && me.data ? seers(tokens.data, me.data.token_id) : undefined;

  const [making, setMaking] = useState(false);
  const [why, setWhy] = useState<AddressProblem | null>(null);
  const [look, setLook] = useState<'' | 'on' | 'late'>(until > Date.now() ? 'on' : '');
  const [cmd, setCmd] = useState(false);
  const [addr, setAddr] = useState('');
  const [trying, setTrying] = useState(false);
  const [bad, setBad] = useState('');
  const [fresh, setFresh] = useState(false);
  /** «Quién ya llegó», after a move. */
  const [far, setFar] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const seen = home.visible;
  const text = (p: AddressProblem) => s.reach.why[p.reason](at);

  const found = (url: string) => {
    until = 0;
    setLook('');
    setWhy(null);
    setCmd(false);
    setFresh(true);
    details.setQueryData<HomeInfo>(['home'], (was) => was && { ...was, url, visible: true });
    void details.invalidateQueries({ queryKey: ['home'] });
  };
  const find = async () => {
    try {
      found((await api().homeAddress({})).url);
    } catch {
      if (until && Date.now() > until) {
        until = 0;
        setLook((was) => (was === 'on' ? 'late' : was));
      }
    }
  };

  // When the tab opens it looks once, and then every 5 s while his agent works.
  useEffect(() => {
    if (!seen) void find();
  }, []);
  useEffect(() => {
    if (look !== 'on') return;
    const timer = setInterval(() => void find(), LOOK_EVERY);
    return () => clearInterval(timer);
  }, [look]);
  useEffect(() => {
    if (fresh) ease(root.current!.querySelector('.s3-hero'));
  }, [fresh]);

  const make = async () => {
    setMaking(true);
    try {
      found((await api().homeAddress({ serve: true })).url);
    } catch (error) {
      const p = problem(error);
      if (!p) wrong(error);
      else {
        setWhy(p);
        requestAnimationFrame(() => root.current?.querySelector<HTMLElement>('.r6-agent .btn')?.focus({ preventScroll: true }));
      }
    }
    setMaking(false);
  };
  const ask = () => {
    void platform.copyText(s.reach.ask(home.name, command));
    tell(s.reach.asked);
    if (look !== 'on') until = Date.now() + LOOK_FOR;
    setLook('on');
  };
  const again = () => {
    until = Date.now() + LOOK_FOR;
    setLook('on');
  };
  const check = async (e: React.FormEvent) => {
    e.preventDefault();
    const typed = addr.trim();
    if (!typed || trying) return;
    setTrying(true);
    setBad('');
    try {
      found((await api().homeAddress({ url: /^https?:\/\//i.test(typed) ? typed : `https://${typed}` })).url);
    } catch (error) {
      const p = problem(error);
      setBad(p ? text(p) : reason(error));
    }
    setTrying(false);
  };

  if (seen && far) return <Far home={home} me={atShe} />;
  if (seen)
    return (
      <div ref={root}>
        <div className="s3-hero">
          <h2>{s.reach.seen}</h2>
          <p>{s.reach.seenHelp(atShe)}</p>
        </div>
        <Drawing on fresh={fresh} me={at} who={who} />
        <ul className="s3-list">
          <Row name={s.reach.addressRow} small={<span translate="no">{home.url}</span>}>
            <button type="button" className="btn" onClick={() => void platform.copyText(home.url ?? '').then(() => tell(s.reach.addressCopied))}>
              {s.reach.copy}
            </button>
          </Row>
          <Row name={s.reach.arrived} small={s.reach.arrivedHelp}>
            <button type="button" className="btn" onClick={() => (home.since ? setFar(true) : openSettings('devices'))}>
              {s.reach.look}
            </button>
          </Row>
        </ul>
      </div>
    );

  return (
    <div ref={root}>
      <div className="s3-hero">
        <h2>{s.reach.only(at)}</h2>
        <p>{s.reach.onlyHelp}</p>
      </div>
      <Drawing on={false} fresh={false} me={at} who={who} />
      <div className="r6-make">
        <button type="button" className={why ? 'btn' : 'btn ink'} disabled={making} onClick={() => void make()}>
          {making ? s.reach.making : why ? s.reach.again : s.reach.make}
        </button>
        <p className={why ? 'r6-bad' : undefined} role="status">
          {why ? text(why) : s.reach.safe}
          {why?.reason === 'tailscale_https_off' && (
            <>
              {' '}
              <button type="button" className="link" onClick={() => platform.openExternal(why.link ?? HTTPS)}>
                {s.reach.https}
              </button>
            </>
          )}
        </p>
      </div>
      {why && (
        <ul className="s3-list r6-agent">
          <li>
            <div className="s3-two">
              <b>{s.reach.agent}</b>
              {look === 'on' ? (
                <>
                  <small className="r6-look" role="status">
                    <i className="r6-spin" aria-hidden="true" />
                    {s.reach.looking}
                  </small>
                  <small>{s.reach.lookingHelp}</small>
                </>
              ) : (
                <small role="status">{look === 'late' ? s.reach.late : s.reach.agentHelp}</small>
              )}
            </div>
            {look === 'late' ? (
              <button type="button" className="btn ink" onClick={again}>
                {s.reach.lookAgain}
              </button>
            ) : (
              <button type="button" className={look ? 'btn' : 'btn ink'} onClick={ask}>
                {look ? s.reach.copyAgain : s.reach.copyAsk}
              </button>
            )}
          </li>
        </ul>
      )}
      <p className="s3-note r6-last">
        <button type="button" className="link" aria-expanded={cmd} onClick={() => setCmd(!cmd)}>
          {cmd ? s.reach.hideCommand : s.reach.command}
        </button>
      </p>
      {cmd && (
        <>
          <ul className="s3-list r6-hand">
            <li>
              <code translate="no">{command}</code>
              <button type="button" className="btn" onClick={() => void platform.copyText(command).then(() => tell(s.reach.commandCopied))}>
                {s.reach.copy}
              </button>
            </li>
            <li className="r6-addr">
              <form className="s3-form" noValidate onSubmit={(e) => void check(e)}>
                <input aria-label={s.reach.address} placeholder={s.reach.paste} value={addr} onChange={(e) => setAddr(e.target.value)} spellCheck={false} autoComplete="off" aria-invalid={bad ? true : undefined} />
                <button type="submit" className="btn" disabled={trying}>
                  {trying ? s.reach.checking : s.reach.check}
                </button>
              </form>
            </li>
          </ul>
          {bad && (
            <p className="s3-note r6-bad" role="status">
              {bad}
            </p>
          )}
        </>
      )}
    </div>
  );
}
