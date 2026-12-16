import { replayMoves } from '../actions.ts';
import { apartSay } from '../apart.ts';
import { didWhat, fresh, news, recap, sentence, taskOf, viewOf } from '../derive.ts';
import { opening } from '../actions.ts';
import { combo, parse } from '../hotkey.ts';
import { showPanel } from '../menu.ts';
import { platform } from '../platform/index.ts';
import { openSettings } from '../settings.ts';
import { halfway, S } from '../store.ts';
import { s } from '../strings/index.ts';
import { markSeen, proveAgain, readJira, retry, skip, reopenHere } from '../sync.ts';
import { ago, atTime } from '../words.ts';
import { Dot, Logo } from './Pieces.tsx';

const showList = (event: React.MouseEvent<HTMLElement>) =>
  showPanel(event.currentTarget.getBoundingClientRect(), s.status.changesLabel, (close) => (
    <div className="news">
      <ol>
        {[...news()].reverse().map((e) => {
          const project = viewOf(taskOf(e.task)?.project_id)?.project;
          return (
            <li key={e.seq}>
              <button
                type="button"
                disabled={!taskOf(e.task)}
                onClick={() => {
                  close();
                  opening.card(e.task);
                }}
              >
                {project && <Logo project={project} size={20} />}
                <span>
                  <b>{e.by}</b> {didWhat(e)}
                </span>
              </button>
              <time dateTime={e.at} title={atTime(e.at)}>
                {ago(e.at)}
              </time>
            </li>
          );
        })}
      </ol>
    </div>
  ));

type Line = { text: string; act?: [name: string, run: () => void] };
const see = (): Line['act'] => [s.status.see, () => openSettings('move')];

/** What the move says, one at a time: the first of the list wins. None stops him; none loses anything. */
function homeLine(): Line | null {
  const home = S.home;
  const to = home?.moved_to;
  if (halfway() && S.halfRead) return { text: s.status.half, act: [s.move.back(home?.name ?? ''), () => void reopenHere()] };
  if (home?.state === 'moving' && to) return { text: s.status.moving(to.name), ...(S.owner && { act: see() }) };
  // The first proof can fail before the home said its name.
  const proving = to?.name || S.proof?.name;
  if (S.proof && proving) return S.proof.trying ? { text: s.status.proving(proving) } : { text: s.status.proofBad(proving), act: [s.status.tryAgain, proveAgain] };
  if (home?.state === 'closed' && to) return { text: to.url ? s.app.movedHere(to.name) : s.status.thereOnly(to.name) };
  const info = S.homeInfo;
  if (info?.state === 'open' && info.problem === 'unreachable' && info.peer) return { text: s.status.oldQuiet(info.peer.name), act: see() };
  if (info?.state === 'open' && info.problem === 'diverged' && info.peer && S.apart) return { text: apartSay(S.apart, info.peer.name), act: see() };
  if (S.brought) return { text: s.move.brought(S.brought.name, S.brought.total, S.brought.commits) };
  return S.movedHere ? { text: s.app.movedHere(S.movedHere) } : null;
}

/** The shortcut to write from any app was taken by another one when the app started: «Elegir» goes to the recorder. */
function hotkeyLine(): Line | null {
  const keys = S.hotkey?.taken && parse(S.hotkey.keys);
  return keys ? { text: s.hotkey.takenLine(combo(keys, platform.os)), act: [s.hotkey.choose, () => openSettings('devices', 'hotkey')] } : null;
}

/** Only what already happened. Nothing here asks for anything. */
export function Status() {
  const last = news().at(-1);
  const seen = S.seenAt ? atTime(S.seenAt) : '';
  const line = S.mode === 'ready' ? (homeLine() ?? hotkeyLine()) : null;
  return (
    <footer id="status">
      {S.offline ? (
        <>
          <span className="warn">{S.hostError ?? s.status.offline(atTime(S.offline))}</span>
          <span className="st">{s.status.readOnly}</span>
          <button type="button" onClick={retry}>
            {s.status.retry}
          </button>
        </>
      ) : S.mode !== 'ready' || S.restoring ? null : line ? (
        <>
          <span className="st" role="status">
            {line.text}
          </span>
          {line.act && (
            <button type="button" onClick={line.act[1]}>
              {line.act[0]}
            </button>
          )}
        </>
      ) : S.play ? (
        <>
          <span className="st">{S.play.at ? sentence(S.play.at) : s.status.before(seen)}</span>
          <button type="button" onClick={skip}>
            {s.status.skip}
          </button>
        </>
      ) : last && fresh() ? (
        <>
          <button type="button" className="st-list" aria-haspopup="dialog" onClick={showList}>
            <Dot />
            {s.status.news(seen, recap())}
          </button>
          <button type="button" data-do="replay" onClick={replayMoves}>
            {s.status.replay}
          </button>
          <button type="button" onClick={() => markSeen()}>
            {s.status.seen}
          </button>
        </>
      ) : S.jira?.error ? (
        <>
          <span className="warn">{s.jira.status[S.jira.error]}</span>
          <span className="st">{s.jira.status.rest}</span>
          <button type="button" onClick={() => (S.jira!.error === 'key' ? openSettings('links') : void readJira())}>
            {S.jira.error === 'key' ? s.jira.changeKey : s.status.retry}
          </button>
        </>
      ) : (
        <>
          <span className="st">
            {s.status.upToDate}
            {last && s.status.last(sentence(last))}
          </span>
          {last && (
            <button type="button" aria-haspopup="dialog" onClick={showList}>
              {s.status.changes}
            </button>
          )}
        </>
      )}
    </footer>
  );
}
