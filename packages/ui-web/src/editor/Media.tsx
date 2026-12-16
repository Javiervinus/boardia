import type { Attachment } from '@task-board/core';
import { EASE, MS } from '@task-board/tokens';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { who } from '../derive.ts';
import { downloadUrl, sizeText, useFile } from '../files.ts';
import { Icon } from '../icons.tsx';
import { showPanel } from '../menu.ts';
import { reduced } from '../motion.ts';
import { platform } from '../platform/index.ts';
import { openSettings } from '../settings.ts';
import { s } from '../strings/index.ts';
import { toast } from '../sync.ts';
import { dropUpload, retryUpload, useUpload, type Upload } from '../uploads.ts';
import { ago } from '../words.ts';
import { enlarge, figures, saveAttachment } from './enlarge.ts';

/** HTML frames are drawn at this size and scaled to the place they have. */
export const FRAME = { w: 880, h: 600 };

const useFrameScale = (on: boolean) => {
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const view = box.current;
    if (!on || !view) return;
    const observer = new ResizeObserver(() => view.style.setProperty('--frame', String(view.clientWidth / FRAME.w)));
    observer.observe(view);
    return () => observer.disconnect();
  }, [on]);
  return box;
};

/** A file that is not seen inside the text: its name, its size, and what to open it with. */
function FileCard({ file, program, close }: { file: Attachment; program: string | null; close: () => void }) {
  // Without a program that shows it, it is only downloaded.
  const open = program ? platform.openFile : null;
  const act = (run: () => void) => () => {
    close();
    run();
  };
  return (
    <div className="box r3-file">
      <div className="r3-sheet">
        <i>{(/\.(\w{1,5})$/.exec(file.name)?.[1] ?? s.media.file).toUpperCase()}</i>
        <p>
          <b>{file.name}</b>
          <span>
            {sizeText(file.size)}. {who(file.author)}, {ago(file.created_at)}
          </span>
        </p>
      </div>
      <div className="r3-do">
        {open && (
          <button type="button" className="btn ink" autoFocus onClick={act(() => void downloadUrl(file.id).then((url) => open(url, file.name)))}>
            {s.media.openWith(program!)}
          </button>
        )}
        <button type="button" className={open ? 'btn' : 'btn ink'} autoFocus={!open} onClick={act(() => saveAttachment(file.id, file.name))}>
          {s.media.save}
        </button>
      </div>
    </div>
  );
}
export async function openCard(file: Attachment, from: Element): Promise<void> {
  const program = await platform.openerOf(file.name).catch(() => null);
  showPanel(from.getBoundingClientRect(), file.name, (close) => <FileCard file={file} program={program} close={close} />);
}

/** A link to a file, alone in its line. */
export function FileButton({ id, children }: { id: string; children?: React.ReactNode }) {
  const link = useFile(id);
  const file = link && link !== 'missing' ? link.file : null;
  return (
    <button className="m-file" type="button" aria-haspopup="dialog" disabled={!file} onClick={(event) => file && void openCard(file, event.currentTarget)}>
      <Icon name="doc" />
      <span>{link === 'missing' ? s.media.missing : (children ?? file?.name)}</span>
      {file && <small>{sizeText(file.size)}</small>}
    </button>
  );
}

const shown = (u: Upload | undefined): u is Upload => !!u?.slow && (u.state !== 'ok' || Date.now() - u.endedAt! < 1000);

/** It fills, and then it goes away by itself. */
const Bar = ({ up }: { up: Upload }) => {
  const bar = useRef<HTMLSpanElement>(null);
  const ok = up.state === 'ok';
  useLayoutEffect(() => {
    if (ok) bar.current!.animate([{ opacity: 1 }, { opacity: 0 }], { duration: reduced() ? 1 : MS.long, delay: MS.short, fill: 'forwards' });
  }, [ok]);
  return (
    <span className="r3-bar" ref={bar} hidden={up.state === 'fail' || up.state === 'limit'}>
      <i style={{ transform: `scaleX(${ok ? 1 : up.got / up.file.size})` }} />
    </span>
  );
};

function Load({ up, onDrop }: { up: Upload; onDrop: () => void }) {
  const row = useRef<HTMLSpanElement>(null);
  const [gone, go] = useState(false);
  const ok = up.state === 'ok';
  useLayoutEffect(() => {
    if (!ok) return;
    const el = row.current!;
    const fold = el.animate([{ height: `${el.offsetHeight}px`, minHeight: 0, opacity: 1 }, { height: 0, minHeight: 0, opacity: 0 }], { duration: reduced() ? 1 : MS.mid, easing: EASE.move, fill: 'forwards' });
    fold.onfinish = () => go(true);
  }, [ok]);
  if (gone) return null;
  const total = sizeText(up.file.size);
  const unit = up.file.size >= 1e9 ? 1e9 : up.file.size >= 1e6 ? 1e6 : 1e3;
  const drop = (
    <button type="button" className="link" onClick={onDrop}>
      {s.upload.remove}
    </button>
  );
  return (
    <span className="r3-load" ref={row}>
      {up.state === 'fail' ? (
        <>
          <span className="warn" role="status">
            {up.refused ? s.upload.refused(up.refused) : s.upload.cut}
          </span>
          {!up.refused && (
            <button type="button" className="link" onClick={() => retryUpload(up.id)}>
              {s.upload.again}
            </button>
          )}
          {drop}
        </>
      ) : up.state === 'limit' ? (
        <>
          <span role="status">{s.upload.over(up.kind, total, Math.round(up.max / 1e6))}</span>
          <button type="button" className="link" onClick={() => openSettings('disk', up.kind)}>
            {s.upload.raise}
          </button>
          {drop}
        </>
      ) : (
        <>
          <span className="num">{s.upload.part((up.got / unit).toFixed(unit === 1e9 || (unit === 1e6 && up.file.size < 1e7) ? 1 : 0).replace('.', ','), total)}</span>
          <button type="button" className="tool" aria-label={s.upload.cancel} title={s.upload.cancel} disabled={ok} onClick={onDrop}>
            <Icon name="x" />
          </button>
        </>
      )}
    </span>
  );
}

const CAPTION = 120;
function Caption({ text, name, change }: { text: string; name: string; change: (text: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (input.current !== document.activeElement) input.current!.value = text;
  }, [text]);
  return (
    <input
      ref={input}
      className="r3-cap"
      defaultValue={text}
      placeholder={s.media.addCaption}
      aria-label={s.media.captionOf(name)}
      maxLength={CAPTION}
      onChange={(event) => change(event.target.value)}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key !== 'Enter' && event.key !== 'Escape') return;
        event.preventDefault();
        event.currentTarget.blur();
      }}
    />
  );
}

interface Props {
  id: string | null;
  alt: string;
  /** In the middle of a line it is small, and its name opens it. */
  chip?: boolean | undefined;
  onRemove?: (() => void) | undefined;
  onCaption?: ((text: string) => void) | undefined;
}

/** A picture, a video, a frame or a file inside a text. The same piece in the editor, in what is only read and while it uploads. */
export function Media({ id, alt, chip, onRemove, onCaption }: Props) {
  const up = useUpload(id);
  const saved = useFile(up && !up.done ? null : (up?.done?.id ?? id));
  const root = useRef<HTMLSpanElement>(null);
  const link = up && !up.done ? { url: up.url, file: { id: up.id, kind: up.kind, name: up.name, size: up.file.size, alt: '', width: null, height: null } } : saved;
  const live = !up || !!up.done;
  const view = useFrameScale(link !== null && link !== 'missing' && link.file.kind === 'html' && live);
  useLayoutEffect(() => {
    if (!root.current || !link || link === 'missing') return;
    const { id, kind, name, size, width, height } = link.file;
    if (!live) return void figures.delete(root.current);
    figures.set(root.current, { id, kind, url: link.url, name, caption: alt, size, w: kind === 'html' ? FRAME.w : width, h: kind === 'html' ? FRAME.h : height });
  });
  if (up?.state === 'gone') return null;
  const drop = () => {
    dropUpload(up!.id);
    onRemove?.();
    toast(s.upload.removed);
  };
  const remove = onRemove && (
    <button className="m-x" type="button" aria-label={s.media.remove(alt || (link && link !== 'missing' ? link.file.name : s.media.photo))} onClick={live ? onRemove : drop}>
      <Icon name="x" />
    </button>
  );
  if (!id || link === 'missing')
    return (
      <span className="m m-file-box" ref={root}>
        <span className="m-file">
          <Icon name="doc" />
          <span>{s.media.missing}</span>
        </span>
        {remove}
      </span>
    );
  if (!link)
    return (
      <span className={chip ? 'm r3-chip' : 'm'} ref={root}>
        <span className="m-view m-wait" />
        {remove}
      </span>
    );
  const { file, url } = link;
  const { kind } = file;
  const name = alt || file.alt || file.name;
  const grow = () => void (live && enlarge(root.current!));
  const ratio = file.width && file.height ? { aspectRatio: `${file.width}/${file.height}` } : undefined;
  const loading = shown(up);
  const bar = loading && <Bar up={up} />;
  const seen = kind === 'image' || kind === 'video';
  return (
    <span className={`m m-${kind === 'file' ? 'file-box' : kind}${loading && up.state !== 'ok' ? ' r3-up' : ''}${chip ? ' r3-chip' : ''}${alt && seen ? ' has-cap' : ''}`} data-up={loading ? up.state : undefined} ref={root}>
      {kind === 'image' && (
        <span className="m-view">
          <img src={url} alt={name} style={ratio} width={file.width ?? undefined} height={file.height ?? undefined} draggable={false} decoding={up ? 'sync' : 'auto'} />
          <button className="m-hit" type="button" tabIndex={chip ? -1 : 0} aria-label={s.media.enlarge(name)} onClick={grow} />
          {bar}
        </span>
      )}
      {kind === 'html' && (
        <span className="m-view" ref={view} style={{ aspectRatio: `${FRAME.w}/${FRAME.h}` }}>
          {live && (
            <>
              <iframe sandbox="" tabIndex={-1} scrolling="no" loading="lazy" src={url} title={name} style={{ width: FRAME.w, height: FRAME.h }} />
              <button className="m-hit" type="button" tabIndex={chip ? -1 : 0} aria-label={s.media.enlarge(name)} onClick={grow} />
              <span className="m-exp" aria-hidden="true">
                <Icon name="grow" />
              </span>
            </>
          )}
          {bar}
        </span>
      )}
      {kind === 'video' && (
        <span className="m-view" style={ratio}>
          <video src={url} muted loop playsInline preload="metadata" />
          <button className="m-play" type="button" tabIndex={chip ? -1 : 0} aria-label={s.media.play(name)} onClick={grow}>
            <Icon name="play" />
          </button>
          {bar}
        </span>
      )}
      {kind === 'file' &&
        (live ? (
          <FileButton id={file.id} />
        ) : (
          <span className="m-file">
            <Icon name="doc" />
            <span>{file.name}</span>
            <small>{sizeText(file.size)}</small>
            {bar}
          </span>
        ))}
      {chip && kind !== 'file' && (
        <button type="button" className="r3-name" onClick={grow}>
          {name}
        </button>
      )}
      {loading && <Load up={up} onDrop={drop} />}
      {!chip && seen && live && (onCaption ? <Caption text={alt} name={file.name} change={onCaption} /> : alt && <span className="r3-cap">{alt}</span>)}
      {remove}
    </span>
  );
}
