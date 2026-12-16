import { EASE, MS } from '@task-board/tokens';
import { useEffect, useRef } from 'react';
import { Icon } from '../icons.tsx';
import { reduced } from '../motion.ts';
import { inHand } from '../password.ts';
import { platform } from '../platform/index.ts';
import { s } from '../strings/index.ts';
import { quiet, tell } from './SettingsParts.tsx';

/** Six plain words go one by one. Any other text goes as it is. */
export function Words({ text, enter = false }: { text: string; enter?: boolean }) {
  const words = text.split(' ');
  const six = words.length === 6 && words.every((x) => x && x.length <= 10);
  return (
    <p className={six ? 'r5-words' : 'r5-words raw'} translate="no">
      {(six ? words : [text]).map((word, i) => (
        <span key={i} ref={(el) => void (el && enter && !reduced() && el.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: MS.mid, delay: 180 + i * 60, easing: EASE.out, fill: 'backwards' }))}>
          {word}
          {i < words.length - 1 && six ? ' ' : ''}
        </span>
      ))}
    </p>
  );
}

/** What comes out of the printer: one page that is enough to come back. */
export function Sheet({ text, place, close }: { text: string; place: string | undefined; close: (printed: boolean) => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const el = box.current!;
    el.querySelector<HTMLElement>('.ink')!.focus();
    if (!quiet()) {
      el.animate([{ opacity: 0 }, { opacity: 1 }], MS.short);
      el.firstElementChild!.animate([{ opacity: 0, transform: 'translateY(16px)' }, { opacity: 1, transform: 'none' }], { duration: MS.long, easing: EASE.out });
    }
    return () => before?.focus();
  }, []);
  return (
    <div
      className="r5-paper"
      role="dialog"
      aria-modal
      aria-label={s.paper.label}
      ref={box}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          close(false);
        }
        if (e.key !== 'Tab') return;
        e.preventDefault();
        const [first, second] = box.current!.querySelectorAll('button');
        (document.activeElement === first ? second : first)!.focus();
      }}
    >
      <article>
        <h2>{s.paper.title}</h2>
        <p>{s.paper.password}</p>
        <Words text={text} />
        <ol>
          <li>{s.paper.install}</li>
          <li>
            {place ? s.paper.copies : s.paper.file}
            {place && <b>{place}</b>}
          </li>
          <li>{s.paper.write}</li>
        </ol>
        <footer>{s.paper.foot(new Date())}</footer>
      </article>
      <div>
        <button type="button" className="btn" onClick={() => close(false)}>
          {s.settings.cancel}
        </button>
        <button
          type="button"
          className="btn ink"
          onClick={() => {
            platform.print();
            close(true);
          }}
        >
          {s.paper.print}
        </button>
      </div>
    </div>
  );
}

/** Copies it, and says where it should end. */
export async function copyPassword(text: string): Promise<boolean> {
  try {
    await platform.copySecret(text);
  } catch {
    tell(s.copies.notCopied);
    return false;
  }
  tell(s.copies.copied);
  return true;
}

/** The card of the password. `seen`: the words are on the screen. */
export function PassCard({ help, enter = false, strong = true, seen, copy, print, children }: { help: string; enter?: boolean; strong?: boolean; seen: boolean; copy: () => void; print: () => void; children?: React.ReactNode }) {
  const text = inHand();
  return (
    <section className="r5-pass">
      <h3>{s.copies.yours}</h3>
      {seen && text && <Words text={text} enter={enter} />}
      <p>{help}</p>
      <div>
        <button type="button" className={strong ? 'btn ink' : 'btn'} onClick={copy}>
          <Icon name="copy" />
          {s.copies.copy}
        </button>
        <button type="button" className="btn" onClick={print}>
          <Icon name="print" />
          {s.copies.print}
        </button>
        {children}
      </div>
    </section>
  );
}
