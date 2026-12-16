import { firstSpace, LIMITS, UnreachableError } from '@task-board/core';
import { useState } from 'react';
import { pick } from '../actions.ts';
import { keyFrom, pairAgain as repair } from '../pairing.ts';
import { platform, type SavedServer } from '../platform/index.ts';
import { Icon } from '../icons.tsx';
import { halfway, S, update } from '../store.ts';
import { s } from '../strings/index.ts';
import { connect, failed, pull, send } from '../sync.ts';
import { arrive, First, Half, opening } from './First.tsx';

/** What this device was given to start: an address, and sometimes a code that works once. */
export const given = { url: '', code: '', host: false, canHost: false };

export async function pair(url: string, code: string): Promise<void> {
  const { saved } = await keyFrom(url, code, platform.deviceName());
  await platform.secureStore.write(saved);
  await connect(saved);
}

/** The same board at another address, with a code: see `pairing.ts`. */
export const pairAgain = (address: string, code: string, here: { instance_id: string; token_id: string }): Promise<SavedServer | null> =>
  repair(address, code, here, { store: platform.secureStore, name: platform.deviceName() });

/** With a code from another computer. `back`: it came from the first screen. `url`: the board it opens, when known. */
export function Connect({ back, url }: { back?: () => void; url?: string }) {
  const server = url ?? given.url;
  const [error, setError] = useState(S.hostError ?? '');
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="first connect"
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        setBusy(true);
        setError('');
        pair(String(data.get('server') ?? server), String(data.get('code')))
          .catch((x: unknown) => setError(x instanceof UnreachableError || x instanceof TypeError ? s.connect.unreachable : s.connect.wrong))
          .finally(() => setBusy(false));
      }}
    >
      <h2>{back ? s.first.code : s.connect.title}</h2>
      <p>{back ? s.first.codeHelp : s.connect.help}</p>
      {platform.app && !(back && server) && (
        <label>
          {s.connect.server}
          <input name="server" type="text" inputMode="url" required autoComplete="off" spellCheck={false} defaultValue={server} autoFocus={!server} />
        </label>
      )}
      <label>
        {s.connect.code}
        <input name="code" required autoComplete="one-time-code" autoCapitalize="characters" spellCheck={false} autoFocus={!platform.app || !!server} />
      </label>
      <div>
        <button type="submit" className="btn ink" disabled={busy}>
          {back ? s.first.open : s.connect.go}
        </button>
        {back && (
          <button type="button" className="btn" onClick={back}>
            {s.first.back}
          </button>
        )}
        <span role="alert">{error}</span>
      </div>
    </form>
  );
}

/** Why the board of this computer did not start, for the first screen when it comes back. */
const notStarted = { text: '' };

/** The first time on a computer that can keep the board: it starts here, or this one joins the board of another. */
function Start() {
  const [join, setJoin] = useState(false);
  if (join) return <Connect back={() => setJoin(false)} />;
  const begin = (at: 'zero' | 'file') => {
    opening.at = at;
    notStarted.text = '';
    update(() => (S.mode = 'loading'));
    platform
      .host!.start()
      .then((local) => pair(local.url, local.code))
      .catch((x: unknown) => {
        notStarted.text = x instanceof Error ? x.message : String(x);
        update(() => (S.mode = 'connect'));
      });
  };
  return (
    <div className="f3" ref={arrive}>
      <h2>{s.first.title}</h2>
      <div className="f3-two">
        <button type="button" onClick={() => begin('zero')}>
          <Icon name="plus" />
          <b>{s.first.zero}</b>
          <span>{s.first.zeroHelp}</span>
        </button>
        <button type="button" onClick={() => begin('file')}>
          <Icon name="copies" />
          <b>{s.first.restore}</b>
          <span>{s.first.restoreHelp}</span>
        </button>
      </div>
      <button type="button" className="f3-join" onClick={() => setJoin(true)}>
        <Icon name="mac" />
        <span>
          <b>{s.first.join}</b>
          <small>{s.first.joinHelp}</small>
        </span>
      </button>
      <p className="f3-bad warn" role="alert">
        {notStarted.text}
      </p>
    </div>
  );
}

/** The folder of the first project, with the one the server would choose already chosen. */
export const SpaceField = () => (
  <label>
    {s.blank.space}
    <select name="space" defaultValue={firstSpace(S.spaces)?.id}>
      {S.spaces.map((x) => (
        <option key={x.id} value={x.id}>
          {x.name}
        </option>
      ))}
    </select>
  </label>
);

export function Empty() {
  const [making, make] = useState(false);
  return (
    <form
      className="first connect r3-mid"
      ref={arrive}
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        const name = String(data.get('name')).trim();
        if (!name) return;
        void send('createProject', { name, space: String(data.get('space')) })
          .then(async (made) => {
            await pull();
            pick([made.id], 'home');
          })
          .catch(failed);
      }}
    >
      <h2>{s.blank.empty}</h2>
      <p>{s.blank.emptyHelp}</p>
      {making && (
        <>
          <label>
            {s.blank.name}
            <input name="name" required autoFocus autoComplete="off" maxLength={LIMITS.title} />
          </label>
          <SpaceField />
        </>
      )}
      <div>
        {making ? (
          <button key="go" type="submit" className="btn ink">
            {s.blank.create}
          </button>
        ) : (
          <button key="make" type="button" className="btn ink" onClick={() => make(true)}>
            {s.blank.create}
          </button>
        )}
      </div>
    </form>
  );
}

const BARS = [88, 240, 112, 190, 74, 280, 120, 210, 96, 250, 66, 170, 104, 230, 82, 260, 92, 200];
const Loading = () => (
  <div className="sk" role="status">
    <p>{s.blank.loading}</p>
    {Array.from({ length: 9 }, (_, i) => (
      <div key={i} className="sk-row">
        <i style={{ width: BARS[i * 2] }} />
        <i style={{ width: BARS[i * 2 + 1] }} />
      </div>
    ))}
  </div>
);

export function Blank() {
  if (S.mode === 'connect') return platform.host && given.canHost && !given.host ? <Start /> : <Connect />;
  if (S.mode === 'loading') return <Loading />;
  if (S.mode === 'ready' && halfway() && !S.halfRead) return <Half />;
  return S.mode === 'ready' && (S.restoring || !S.projects.length) ? <First /> : null;
}
