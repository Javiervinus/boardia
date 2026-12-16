import { UPLOAD_LIMITS, type JiraBlock, type JiraComment, type JiraFile, type JiraInline, type JiraItem, type Task } from '@task-board/core';
import { EASE, MS } from '@task-board/tokens';
import { useQuery } from '@tanstack/react-query';
import { createElement, Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { openInJira } from '../actions.ts';
import { jiraItemOf, kidsOf, opened, taskOf } from '../derive.ts';
import { openCard } from '../detail.ts';
import { figures, enlarge } from '../editor/enlarge.ts';
import { act, actText, busy, canMove, forget, moveMenu, movingTo, switchedOff, turnOn, whyOf } from '../jiraMove.ts';
import { pressedOpen, pressToPick } from '../menu.ts';
import { serverBase, sizeText } from '../files.ts';
import { Icon } from '../icons.tsx';
import { ageClass, daysIn, laneColumns } from '../lane.ts';
import { reduced } from '../motion.ts';
import { platform } from '../platform/index.ts';
import { S } from '../store.ts';
import { s } from '../strings/index.ts';
import { api, details, failed, toast } from '../sync.ts';
import { atTime, dateOf, days, dueText } from '../words.ts';
import { Avatar, prText, readText, TypeIcon } from './Jira.tsx';

const ICONS = { todo: 'todo', doing: 'doing', done: 'done' } as const;
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const web = (url: string) => /^https?:\/\//i.test(url);

/** The way to a file: a picture up to 25 MB is seen here, any file up to 200 MB is saved, a bigger one opens in Jira. */
const seen = (f: JiraFile) => f.image && f.size <= UPLOAD_LIMITS.image;
const big = (f: JiraFile) => f.size > UPLOAD_LIMITS.file;

interface Ctx {
  task: Task;
  files: JiraFile[];
  thumbs: Map<string, string>;
  view: (file: JiraFile, from: HTMLElement) => void;
}

function Inline({ list }: { list: JiraInline[] }) {
  return list.map((x, i) => {
    if (x.type === 'break') return <br key={i} />;
    if (x.type === 'mention')
      return (
        <span key={i} className="j-at">
          {x.text}
        </span>
      );
    if (x.type === 'emoji') return <Fragment key={i}>{x.text}</Fragment>;
    let el: ReactNode = x.code ? <code>{x.text}</code> : x.text;
    if (x.italic) el = <em>{el}</em>;
    if (x.bold) el = <strong>{el}</strong>;
    if (x.link && web(x.link)) {
      const url = x.link;
      el = (
        <a
          href={url}
          onClick={(e) => {
            e.preventDefault();
            platform.openExternal(url);
          }}
        >
          {el}
        </a>
      );
    }
    return <Fragment key={i}>{el}</Fragment>;
  });
}

/** Something Jira has that the board does not draw: a card that says so and opens Jira. A picture of the task is shown. */
function Piece({ block, ctx }: { block: Extract<JiraBlock, { type: 'image' | 'unknown' }>; ctx: Ctx }) {
  const file = block.type === 'image' && block.attachment ? ctx.files.find((f) => f.id === block.attachment) : undefined;
  const thumb = file && seen(file) && ctx.thumbs.get(file.id);
  if (file && thumb)
    return (
      <button type="button" className="j-shot" aria-label={s.jira.see(file.name)} onClick={(e) => ctx.view(file, e.currentTarget)}>
        <span className="m-view">
          <img src={thumb} alt={file.name} draggable={false} />
        </span>
      </button>
    );
  const image = block.type === 'image';
  return (
    <div className="j-piece">
      <Icon name={image ? 'pic' : 'piece'} />
      <span>{image ? s.jira.picture : s.jira.piece}</span>
      <button type="button" className="link" onClick={() => openInJira(ctx.task.id)}>
        {s.jira.open}
      </button>
    </div>
  );
}

/** What Jira wrote, as plain pieces: never its HTML. */
function Blocks({ list, ctx }: { list: JiraBlock[]; ctx: Ctx }) {
  return list.map((b, i) => {
    switch (b.type) {
      case 'paragraph':
        return (
          <p key={i}>
            <Inline list={b.content} />
          </p>
        );
      case 'heading':
        return createElement(`h${Math.min(Math.max(b.level, 1), 4)}`, { key: i }, <Inline list={b.content} />);
      case 'list': {
        const items = b.items.map((item, k) => (
          <li key={k}>
            <Blocks list={item} ctx={ctx} />
          </li>
        ));
        return b.ordered ? <ol key={i}>{items}</ol> : <ul key={i}>{items}</ul>;
      }
      case 'quote':
        return (
          <blockquote key={i}>
            <Blocks list={b.content} ctx={ctx} />
          </blockquote>
        );
      case 'code':
        return (
          <pre key={i}>
            <code>{b.text}</code>
          </pre>
        );
      case 'table':
        return (
          <table key={i}>
            <tbody>
              {b.rows.map((row, r) => (
                <tr key={r}>
                  {row.map((cell, c) => (
                    <td key={c}>
                      <Blocks list={cell} ctx={ctx} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        );
      case 'rule':
        return <hr key={i} />;
      default:
        return <Piece key={i} block={b} ctx={ctx} />;
    }
  });
}

function Sec({ title, num, children }: { title: string; num?: string | number; children: ReactNode }) {
  return (
    <section className="j-sec">
      <h4>
        {title}
        {num !== undefined && num !== '' && <span className="num">{num}</span>}
      </h4>
      {children}
    </section>
  );
}

const Grey = ({ widths }: { widths: number[] }) => (
  <div className="j-sk" aria-hidden="true">
    {widths.map((w, i) => (
      <i key={i} style={{ width: `${w}%` }} />
    ))}
  </div>
);

/** Asks the server for an address of the file that lasts a few minutes. */
const linkOf = async (key: string, file: JiraFile, mode: 'view' | 'save'): Promise<string> => {
  const [link] = await api().jiraFileLinks({ key, items: [{ id: file.id, mode }] });
  if (!link) throw new Error(s.app.failed);
  return serverBase() + link.path;
};
const save = (key: string, file: JiraFile) =>
  void linkOf(key, file, 'save').then((url) => {
    platform.saveFile(url, file.name);
    toast(s.media.saved(file.name));
  }, failed);

function Facts({ task: t, item }: { task: Task; item: JiraItem }) {
  const pr = item.code?.pr;
  const due = t.due_date;
  const late = !!due && opened(t) && days(due) > 0;
  return (
    <dl className="j-facts">
      <div>
        <dt>{s.jira.owner}</dt>
        <dd>
          <Avatar item={item} size={20} say={false} />
          {item.mine ? s.jira.you : (item.assignee ?? s.jira.nobody)}
        </dd>
      </div>
      <div>
        <dt>{s.jira.code}</dt>
        <dd>
          {pr?.url ? (
            <button type="button" className="link j-code" onClick={() => platform.openExternal(pr.url!)}>
              <span className={`j-pr ${pr.state}`} aria-hidden="true">
                <Icon name={pr.state === 'merged' ? 'merged' : 'pr'} />
              </span>
              {prText(item)}
            </button>
          ) : item.code?.pr || item.code?.branch ? (
            <span className="j-code">
              <span className={`j-pr ${item.code.pr?.state ?? 'branch'}`} aria-hidden="true">
                <Icon name={item.code.pr ? (item.code.pr.state === 'merged' ? 'merged' : 'pr') : 'branch'} />
              </span>
              {prText(item)}
            </span>
          ) : (
            <span className="none">{s.jira.noCode}</span>
          )}
        </dd>
      </div>
      <div>
        <dt>{s.jira.date}</dt>
        <dd className={late ? 'late' : due ? '' : 'none'}>{due ? capital(dueText(due)) : s.jira.noDate}</dd>
      </div>
    </dl>
  );
}

/**
 * His own task, with the switch on: its state is a button that opens «Mover a». While Jira answers it says
 * where it goes and waits; a small one sits on each subtask.
 */
function Pill({ item, small = false }: { item: JiraItem; small?: boolean }) {
  const to = movingTo(item.key);
  const off = !!to || busy() || !!S.jira?.error || !!S.offline;
  return (
    <button
      type="button"
      className={`j-chip j-mv ${item.category}${small ? ' sm' : ''}`}
      aria-haspopup="menu"
      aria-label={to ? s.jira.movingTo(to) : s.jira.toMove(item.status)}
      disabled={off}
      onPointerDown={(e) => {
        const el = e.currentTarget;
        if (pressToPick(e, () => void moveMenu(item, el.getBoundingClientRect(), el))) e.preventDefault();
      }}
      onClick={(e) => !pressedOpen(e.currentTarget) && void moveMenu(item, e.currentTarget.getBoundingClientRect(), e.currentTarget)}
    >
      {!small && <Icon name={ICONS[item.category]} />}
      <span>{item.status}</span>
      {to && small ? <i className="j-spin" aria-hidden="true" /> : <Icon name="down" />}
    </button>
  );
}

/** What Jira answered, under the state, with the one thing he can do about it. */
function Why({ id }: { id: string }) {
  const w = whyOf(id);
  if (!w) return null;
  return (
    <p className={`j-why${w.strong ? ' strong' : ''}`} role="status">
      <Icon name="alert" />
      <span>
        {w.text}
        {w.act && (
          <>
            {' '}
            <button type="button" className="link" onClick={() => act(id, w.act)}>
              {actText(w.act)}
            </button>
          </>
        )}
      </span>
    </p>
  );
}

function Subs({ task: t }: { task: Task }) {
  const kids = kidsOf(t.id);
  if (!kids.length) return null;
  const done = kids.filter((x) => x.category === 'done').length;
  return (
    <Sec title={s.jira.subtasks} num={s.jira.ready(done, kids.length)}>
      <ul className="j-subs">
        {kids.map((k) => {
          const item = jiraItemOf(k);
          const cat = item?.category ?? (k.category === 'done' ? 'done' : k.category === 'doing' ? 'doing' : 'todo');
          return (
            <li key={k.id}>
              <button type="button" className="j-so" data-open={k.id} onClick={(e) => openCard(k.id, { source: e.currentTarget })}>
                <span className={`j-sc ${cat}`}>
                  <Icon name={ICONS[cat]} />
                </span>
                <span className="t">{k.title}</span>
              </button>
              {item && (canMove(item) ? <Pill item={item} small /> : <small className="j-sst">{item.status}</small>)}
              {item && <Avatar item={item} />}
              {item && <Why id={item.key} />}
            </li>
          );
        })}
      </ul>
    </Sec>
  );
}

function FileRow({ file: f, ctx }: { file: JiraFile; ctx: Ctx }) {
  const thumb = seen(f) && ctx.thumbs.get(f.id);
  if (big(f))
    return (
      <li>
        <button type="button" onClick={() => openInJira(ctx.task.id)}>
          <span className="j-doc">
            <Icon name="doc" />
          </span>
          <span className="t">
            <b>{f.name}</b>
            <small>{s.jira.big(sizeText(f.size))}</small>
          </span>
          <Icon name="out" />
        </button>
      </li>
    );
  return (
    <li>
      <button type="button" aria-label={seen(f) ? s.jira.see(f.name) : undefined} onClick={(e) => (seen(f) ? ctx.view(f, e.currentTarget) : save(ctx.task.key, f))}>
        {thumb ? (
          <span className="m-view">
            <img src={thumb} alt="" draggable={false} />
          </span>
        ) : (
          <span className="j-doc">
            <Icon name={f.image ? 'pic' : 'doc'} />
          </span>
        )}
        <span className="t">
          <b>{f.name}</b>
          <small>{s.jira.file(sizeText(f.size), f.author, f.created_at ? s.jira.ago(days(f.created_at)) : '')}</small>
        </span>
      </button>
    </li>
  );
}

function Said({ comment: c, ctx, old }: { comment: JiraComment; ctx: Ctx; old: boolean }) {
  return (
    <li className={old ? 'j-old' : undefined}>
      <Avatar item={{ assignee: c.author, mine: false }} size={28} say={false} />
      <div>
        <p className="j-who">
          <b>{c.author}</b>
          {c.created_at && <time dateTime={c.created_at}>{s.jira.when(days(c.created_at), dateOf(c.created_at))}</time>}
        </p>
        <div className="rich">
          <Blocks list={c.body} ctx={ctx} />
        </div>
      </div>
    </li>
  );
}

/**
 * A task of Jira, in the order he reads it: what it is, where it is and who has it come from the board at once;
 * the description, the files and the comments are read from Jira when it opens, and are never kept.
 */
export function JiraTask({ task: t, item }: { task: Task; item: JiraItem }) {
  const jira = S.jira!;
  const issue = useQuery(
    { queryKey: ['jira-issue', t.key], queryFn: () => api().jiraIssue(t.key), enabled: !S.offline && jira.error !== 'key', gcTime: 0, retry: 1 },
    details,
  );
  const data = issue.data;
  const shown = (data?.files ?? []).filter(seen);
  const thumbs = useQuery(
    {
      queryKey: ['jira-thumbs', t.key, shown.map((f) => f.id).join()],
      queryFn: () => api().jiraFileLinks({ key: t.key, items: shown.slice(0, 100).map((f) => ({ id: f.id, mode: 'thumb' as const })) }),
      enabled: shown.length > 0,
      gcTime: 0,
    },
    details,
  );
  const [older, setOlder] = useState<{ list: JiraComment[]; next: number | null; busy: boolean }>({ list: [], next: null, busy: false });
  const body = useRef<HTMLDivElement>(null);
  const showed = useRef(!!data);
  const was = useRef(0);

  const down = issue.isError || (!data && (!!jira.error || S.offline));
  const lanes = laneColumns(jira);
  const column = lanes.columns[lanes.at(item)]?.name ?? item.status;
  const up = taskOf(t.parent?.id) ?? t.parent;
  const n = daysIn(item);
  const ctx: Ctx = {
    task: t,
    files: data?.files ?? [],
    thumbs: new Map((thumbs.data ?? []).map((l) => [l.id, serverBase() + l.path])),
    view: (file, from) =>
      void linkOf(t.key, file, 'view').then((url) => {
        if (!from.isConnected) return;
        figures.set(from, { id: file.id, kind: 'image', url, name: file.name, caption: '', size: file.size, w: null, h: null, save: () => save(t.key, file) });
        void enlarge(from);
      }, failed),
  };
  const comments = data ? [...data.comments.comments, ...older.list] : [];
  const next = older.list.length ? older.next : (data?.comments.next ?? null);
  const rest = data ? Math.max(0, data.comments.total - comments.length) : 0;

  // What arrives from Jira fades in once, where the grey lines were.
  useLayoutEffect(() => {
    if (!data || showed.current) return;
    showed.current = true;
    if (reduced()) return;
    body.current?.querySelectorAll<HTMLElement>('.j-sec').forEach((sec, i) => {
      sec.animate([{ opacity: 0, transform: 'translateY(3px)' }, { opacity: 1, transform: 'none' }], { duration: MS.mid, delay: i * 30, easing: EASE.out, fill: 'backwards' });
    });
  }, [data]);
  // The older comments come in one after the other.
  useLayoutEffect(() => {
    const added = older.list.length - was.current;
    was.current = older.list.length;
    if (added <= 0 || reduced()) return;
    [...(body.current?.querySelectorAll<HTMLElement>('.j-talk > li') ?? [])].slice(-added).forEach((li, i) => {
      li.animate([{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }], { duration: MS.mid, delay: i * 40, easing: EASE.out, fill: 'backwards' });
    });
  }, [older.list.length]);

  const bring = () => {
    if (next === null || older.busy) return;
    setOlder((o) => ({ ...o, busy: true }));
    api()
      .jiraComments(t.key, next)
      .then(
        (page) => setOlder((o) => ({ list: [...o.list, ...page.comments.filter((c) => !comments.some((x) => x.id === c.id))], next: page.next, busy: false })),
        (error: unknown) => {
          setOlder((o) => ({ ...o, busy: false }));
          failed(error);
        },
      );
  };

  const lock = jira.writes && !item.mine ? s.jira.lockOf(item.assignee ?? s.jira.nobody) : s.jira.lock;
  const mine = canMove(item);
  const to = movingTo(item.key);
  const subs = <Subs task={t} />;
  // An answer of Jira belongs to the task it was about.
  useEffect(() => forget, [t.key]);

  return (
    <div className="jd">
      <p className="j-kind">
        <TypeIcon item={item} />
        <span>
          {up ? (
            <>
              {s.jira.subOf}
              <button type="button" className="link" data-open={up.id} onClick={(e) => openCard(up.id, { source: e.currentTarget })}>
                {up.key}, {up.title}
              </button>
            </>
          ) : t.external_parent_key ? (
            `${s.jira.subOf}${t.external_parent_key}`
          ) : (
            item.type.name
          )}
        </span>
      </p>
      <h2 className="j-t">{t.title}</h2>
      <div className="j-st">
        {mine ? (
          <Pill item={item} />
        ) : (
          <span className={`j-chip ${item.category}`}>
            <Icon name={ICONS[item.category]} />
            <span>{item.status}</span>
          </span>
        )}
        {to ? (
          <span className="j-saving" role="status">
            <i className="j-spin" aria-hidden="true" />
            {s.jira.movingTo(to)}
          </span>
        ) : (
          item.category !== 'done' && (
            <span className={`j-age ${ageClass(n)}`.trim()} title={s.jira.inColumn(column, n)}>
              <Icon name="clock2" />
              {s.jira.inHere(n)}
            </span>
          )
        )}
        {!mine &&
          (switchedOff(item) ? (
            <span className="j-ro j-off">
              <Icon name="lock" />
              {s.jira.switchOff}
              <button type="button" className="btn ink" title={s.jira.writesHelp} onClick={() => void turnOn().then((on) => on && toast(s.jira.nowOnHere))}>
                {s.jira.turnOn}
              </button>
            </span>
          ) : (
            <span className="j-ro">
              <Icon name="lock" />
              {lock}
            </span>
          ))}
      </div>
      <Why id={item.key} />
      {down && (
        <p className="j-down">
          <Icon name="alert" />
          <span>{s.jira.unread(atTime(jira.read_at))}</span>
        </p>
      )}
      <Facts task={t} item={item} />
      <div ref={body}>
        {down ? (
          <>
            {subs}
            <p className="j-later">{s.jira.later}</p>
          </>
        ) : !data ? (
          <>
            <Sec title={s.jira.description}>
              <Grey widths={[92, 84, 58]} />
            </Sec>
            {subs}
            <Sec title={s.jira.filesAndComments}>
              <Grey widths={[70, 46]} />
            </Sec>
            <p className="sr" role="status">
              {s.jira.reading}
            </p>
          </>
        ) : (
          <>
            <Sec title={s.jira.description}>
              {data.description?.length ? (
                <div className="rich">
                  <Blocks list={data.description} ctx={ctx} />
                </div>
              ) : (
                <p className="none">{s.jira.noDescription}</p>
              )}
            </Sec>
            {subs}
            {data.files.length > 0 && (
              <Sec title={s.jira.files} num={data.files.length}>
                <ul className="j-files">
                  {data.files.map((f) => (
                    <FileRow key={f.id} file={f} ctx={ctx} />
                  ))}
                </ul>
              </Sec>
            )}
            <Sec title={s.jira.comments} num={data.comments.total || ''}>
              {comments.length ? (
                <ul className="j-talk">
                  {comments.map((c, i) => (
                    <Said key={c.id} comment={c} ctx={ctx} old={i >= data.comments.comments.length} />
                  ))}
                </ul>
              ) : (
                <p className="none">{s.jira.noComments}</p>
              )}
              <div className="j-tf">
                {next !== null && rest > 0 && (
                  <button type="button" className="j-older" disabled={older.busy} onClick={bring}>
                    {older.busy ? (
                      <>
                        <i className="j-spin" aria-hidden="true" />
                        {s.jira.bringing}
                      </>
                    ) : (
                      s.jira.older(rest)
                    )}
                  </button>
                )}
                <button type="button" className="btn j-say" onClick={() => openInJira(t.id)}>
                  {s.jira.say}
                  <Icon name="out" />
                </button>
              </div>
            </Sec>
          </>
        )}
      </div>
      <footer className="j-foot">
        <button type="button" className="btn" onClick={() => openInJira(t.id)}>
          {s.jira.open}
          <Icon name="out" />
        </button>
        <small>{readText(data && !down ? data.read_at : jira.read_at)}</small>
      </footer>
    </div>
  );
}
