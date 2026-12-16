import { ApiError, type JiraState } from '@task-board/core';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { viewOf } from '../derive.ts';
import { Icon } from '../icons.tsx';
import { platform } from '../platform/index.ts';
import { s } from '../strings/index.ts';
import { api, details, reason } from '../sync.ts';
import { atTime, dateOf, days } from '../words.ts';
import { laneColumns } from '../lane.ts';
import { Logo } from './Pieces.tsx';

const TOKENS = 'https://id.atlassian.com/manage-profile/security/api-tokens';
/** The longest life Atlassian gives to a key. */
const inOneYear = () => {
  const d = new Date();
  return `${d.getFullYear() + 1}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(Math.min(d.getDate(), 28)).padStart(2, '0')}`;
};

const Line = ({ label, ...input }: { label: string } & React.ComponentProps<'input'>) => (
  <li>
    <label>
      <b>{label}</b>
      <input autoComplete="off" spellCheck={false} {...input} />
    </label>
  </li>
);

/** He pastes the key himself. It goes to his server and nothing shows it again. */
function JiraForm({ fresh, saved, cancel }: { fresh: boolean; saved: (next: JiraState) => void; cancel: () => void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const form = useRef<HTMLFormElement>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const field = (name: string) => form.current!.elements.namedItem(name) as HTMLInputElement | null;
    const value = (name: string) => field(name)?.value.trim() ?? '';
    const empty = ['site', 'email', 'token'].find((name) => field(name) && !value(name));
    if (empty) return field(empty)!.focus();
    setBusy(true);
    setProblem('');
    const key = { token: value('token'), expires_on: value('expires') || null };
    try {
      saved(await (fresh ? api().connectJira({ site: value('site'), email: value('email'), ...key }) : api().setJiraToken(key)));
    } catch (error) {
      setBusy(false);
      setProblem(reason(error));
      field(fresh && error instanceof ApiError && error.code === 'jira_site' ? 'site' : 'token')?.focus();
    }
  };
  return (
    <form
      ref={form}
      className="s3-jira"
      noValidate
      onSubmit={(e) => void submit(e)}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        cancel();
      }}
    >
      <ul className="s3-list">
        <li>
          <div className="s3-two">
            <b>{s.jira.makeKey}</b>
            <small>{s.jira.makeKeyHelp}</small>
          </div>
          <button type="button" className="btn" onClick={() => platform.openExternal(TOKENS)}>
            {s.jira.atlassian}
            <Icon name="out" />
          </button>
        </li>
        {fresh && (
          <>
            <Line label={s.jira.site} name="site" placeholder={s.jira.siteHint} inputMode="url" autoCapitalize="off" autoFocus />
            <Line label={s.jira.email} name="email" type="email" placeholder={s.jira.emailHint} autoComplete="email" />
          </>
        )}
        <Line label={s.jira.key} name="token" type="password" placeholder={s.jira.keyHint} autoComplete="new-password" autoFocus={!fresh} />
        <Line label={s.jira.expires} name="expires" type="date" defaultValue={inOneYear()} />
      </ul>
      {problem && (
        <p className="s3-note warn" role="alert">
          {problem}
        </p>
      )}
      <p className="s3-note">{s.jira.keeps}</p>
      <p className="s3-note">{s.jira.never}</p>
      <div className="s3-go">
        <button type="submit" className="btn ink" disabled={busy}>
          {busy ? s.jira.connecting : fresh ? s.jira.connect : s.settings.save}
        </button>
        <button type="button" className="btn" onClick={cancel}>
          {s.settings.cancel}
        </button>
      </div>
    </form>
  );
}

/**
 * The switch to move his tasks of Jira from here. It is born off on each device's server, and only he turns it
 * on. It slides first; then the pane says what changed.
 */
function Writes({ jira, put, wrong }: { jira: JiraState; put: (next: JiraState) => void; wrong: (error: unknown) => void }) {
  const [on, set] = useState(jira.writes);
  const busy = useRef(false);
  useEffect(() => set(jira.writes), [jira.writes]);
  const flip = () => {
    if (busy.current) return;
    busy.current = true;
    const next = !on;
    set(next);
    api()
      .setJiraWrites(next)
      .then(put, (error: unknown) => {
        set(!next);
        wrong(error);
      })
      .finally(() => (busy.current = false));
  };
  return (
    <li>
      <div className="s3-two">
        <b id="j-wn">{s.jira.writes}</b>
        <small>{s.jira.writesHelp}</small>
      </div>
      <button type="button" className="r5-sw" role="switch" aria-checked={on} aria-labelledby="j-wn" onClick={flip}>
        <i />
      </button>
    </li>
  );
}

/**
 * The order of the columns, for when the key cannot read the board of Jira. It starts from what the board shows now;
 * each name goes up or down one place, and saving reads Jira again so every task takes its column.
 */
/** The saved order, with its columns that have no task now, and the states that showed up since, after their neighbour. */
function editable(jira: JiraState): string[] {
  const shown = laneColumns(jira).columns.map((c) => c.name);
  const list = [...(jira.order ?? [])];
  const at = (name: string) => list.findIndex((x) => x.toLowerCase() === name.toLowerCase());
  shown.forEach((name, i) => {
    if (at(name) < 0) list.splice(i ? at(shown[i - 1]!) + 1 : 0, 0, name);
  });
  return list;
}

function Order({ jira, put, wrong }: { jira: JiraState; put: (next: JiraState) => void; wrong: (error: unknown) => void }) {
  const [list, setList] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const save = (order: string[] | null) => {
    if (busy) return;
    setBusy(true);
    api()
      .setJiraOrder(order)
      .then((next) => {
        put(next);
        setList(null);
      }, wrong)
      .finally(() => setBusy(false));
  };
  if (!list)
    return (
      <li>
        <div className="s3-two">
          <b>{s.jira.order}</b>
          <small>{jira.order?.length ? jira.order.join(' → ') : s.jira.orderAuto}</small>
        </div>
        <button type="button" className="btn" onClick={() => setList(editable(jira))}>
          {s.jira.orderChange}
        </button>
      </li>
    );
  const swap = (i: number, j: number) => {
    const next = [...list];
    [next[i], next[j]] = [next[j]!, next[i]!];
    setList(next);
  };
  return (
    <>
      <li>
        <div className="s3-two">
          <b>{s.jira.order}</b>
          <small>{s.jira.orderHelp}</small>
        </div>
      </li>
      {list.map((name, i) => (
        <li key={name} className="j-ord">
          <span className="num">{i + 1}</span>
          <b className="s3-wide">{name}</b>
          <button type="button" className="j-ob up" aria-label={s.jira.orderUp(name)} disabled={i === 0} onClick={() => swap(i, i - 1)}>
            <Icon name="down" />
          </button>
          <button type="button" className="j-ob" aria-label={s.jira.orderDown(name)} disabled={i === list.length - 1} onClick={() => swap(i, i + 1)}>
            <Icon name="down" />
          </button>
        </li>
      ))}
      <li>
        <span className="s3-wide" />
        {jira.order?.length ? (
          <button type="button" className="btn" disabled={busy} onClick={() => save(null)}>
            {s.jira.orderReset}
          </button>
        ) : null}
        <button type="button" className="btn" disabled={busy} onClick={() => setList(null)}>
          {s.settings.cancel}
        </button>
        <button type="button" className="btn ink" disabled={busy} onClick={() => save(list)}>
          {s.settings.save}
        </button>
      </li>
    </>
  );
}

export function JiraLink({ tell }: { tell: (text: string, action?: string, run?: () => void) => void }) {
  const [editing, edit] = useState(false);
  const { data: jira, isError } = useQuery({ queryKey: ['jira'], queryFn: () => api().jira(), refetchOnMount: 'always' });
  const put = (next: JiraState | null) => details.setQueryData(['jira'], next);
  const wrong = (error: unknown) => tell(reason(error));
  if (jira === undefined) return isError ? <p className="s3-note">{s.settings.offline}</p> : null;
  if (editing)
    return (
      <JiraForm
        fresh={!jira}
        cancel={() => edit(false)}
        saved={(next) => {
          put(next);
          edit(false);
          tell(s.jira.works(next.expires_on ? dateOf(next.expires_on) : null));
        }}
      />
    );
  if (!jira)
    return (
      <>
        <ul className="s3-list">
          <li>
            <b className="s3-wide">{s.jira.off}</b>
            <button type="button" className="btn ink" onClick={() => edit(true)}>
              {s.jira.connect}
            </button>
          </li>
        </ul>
        <p className="s3-note">{s.jira.offHelp}</p>
      </>
    );
  const project = viewOf(jira.project_id)?.project;
  const left = jira.expires_on ? -days(jira.expires_on) || 0 : null;
  const bad = jira.error === 'key' || (left !== null && left < 0);
  const soon = bad || (left !== null && left < 15);
  const readOnly = jira.writes && jira.read_only;
  const cut = async () => {
    await api().removeJira();
    put(null);
    tell(s.jira.removed, s.app.undo, () => void api().restoreJira().then(put, wrong));
  };
  return (
    <>
      <ul className="s3-list">
        <li>
          {project && <Logo project={project} size={26} />}
          <div className="s3-two">
            <b>{project?.name ?? jira.site}</b>
            <small>{jira.writes ? s.jira.arrives : s.jira.readOnly}</small>
          </div>
          <span className={jira.error ? 's3-at warn' : 's3-at'}>{s.settings.at(atTime(jira.read_at))}</span>
        </li>
        <Writes jira={jira} put={put} wrong={wrong} />
        <Order jira={jira} put={put} wrong={wrong} />
        {readOnly && (
          <li className="j-rokey">
            <Icon name="alert" />
            <div className="s3-two">
              <b>{s.jira.readOnlyKey}</b>
              <small>{s.jira.readOnlyKeyHelp}</small>
            </div>
          </li>
        )}
        <li>
          <b className={soon ? 's3-wide warn' : 's3-wide'}>{jira.error === 'key' && !(left !== null && left < 0) ? s.jira.refused : s.jira.keyLeft(left)}</b>
          <button type="button" className={soon || readOnly ? 'btn ink' : 'btn'} onClick={() => edit(true)}>
            {s.jira.changeKey}
          </button>
        </li>
        <li>
          <button type="button" className="s3-plain" onClick={() => void cut().catch(wrong)}>
            {s.jira.cut}
          </button>
        </li>
      </ul>
      <p className="s3-note">{bad ? s.jira.lastSeen : jira.writes ? s.jira.agentsMove : s.jira.agents}</p>
    </>
  );
}
