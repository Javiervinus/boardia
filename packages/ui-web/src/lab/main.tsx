import { invoke } from '@tauri-apps/api/core';
import { editorViewCtx } from '@milkdown/kit/core';
import { redo, undo } from '@milkdown/kit/prose/history';
import { NodeSelection, TextSelection } from '@milkdown/kit/prose/state';
import { createClient, hiddenCharacter } from '@task-board/core';
import { SPRING } from '@task-board/tokens';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import '../app.css';
import { configureFiles, theme } from '../files.ts';
import { configureUploads } from '../uploads.ts';
import { Air, flip, flights, rectOf, run, Spring, stop, travel } from '../motion.ts';
import { platform } from '../platform/index.ts';
import { insertBlock, newTable } from '../editor/commands.ts';
import { MarkdownEditor } from '../editor/MarkdownEditor.tsx';
import { Media } from '../editor/Media.tsx';
import { MarkdownView } from '../editor/MarkdownView.tsx';
import { buildEditor, readEditor, type EditorHooks } from '../editor/setup.ts';
import { Popups } from '../ui/Popups.tsx';
import { texts } from './texts.ts';

/** The test of the window: it runs by itself, sends what it saw and quits. */
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const lab = document.getElementById('lab')!;
const results: Record<string, unknown> = {};

async function measure(ms: number, during: () => void | Promise<void>) {
  const frames: number[] = [];
  let last = 0;
  let on = true;
  const loop = (now: number) => {
    if (last) frames.push(now - last);
    last = now;
    if (on) requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  await Promise.all([during(), wait(ms)]);
  on = false;
  const sorted = [...frames].sort((a, b) => a - b);
  const at = (p: number) => Number((sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0).toFixed(1));
  const slow = frames.filter((f) => f > 34).length;
  const minute = Math.ceil(frames.length / Math.max(1, Math.round(ms / 60_000)));
  return { frames: frames.length, median: at(0.5), p95: at(0.95), p99: at(0.99), p9999: at(0.9999), worst: at(1), slow, slowPercent: Number(((slow / Math.max(1, frames.length)) * 100).toFixed(2)), perMinute: ms >= 120_000 ? Array.from({ length: Math.round(ms / 60_000) }, (_, i) => frames.slice(i * minute, (i + 1) * minute).filter((f) => f > 34).length) : undefined };
}

const card = (i: number) => {
  const li = document.createElement('li');
  li.className = `card s${i % 4}`;
  li.dataset.id = String(i);
  li.innerHTML = `<div class="c-top"><span>Proyecto ${i % 9}</span><span class="num">${i % 12} d</span></div><div class="c-title">Tarea de prueba número ${i} con un título de dos líneas</div>${i % 3 ? '' : '<div class="c-note">Quedó a medias la validación del formulario</div>'}`;
  return li;
};

async function board(ms: number) {
  lab.innerHTML = '<div id="board" style="display:grid;grid-template-columns:repeat(3,1fr);gap:16px;height:100vh;padding:16px;overflow:hidden"></div>';
  const columns = [0, 1, 2].map(() => {
    const ul = document.createElement('ul');
    ul.style.cssText = 'display:flex;flex-direction:column;gap:8px;overflow:hidden auto;min-width:0';
    lab.firstElementChild!.append(ul);
    return ul;
  });
  for (let i = 0; i < 200; i++) columns[i % 3]!.append(card(i));
  await wait(400);
  let alive = true;
  const move = () => {
    const chosen = new Map<HTMLElement, ReturnType<typeof rectOf>>();
    for (let n = 0; n < 40 && chosen.size < 20; n++) {
      const from = columns[n % 3]!;
      const el = from.children[Math.floor(Math.random() * Math.min(9, from.children.length))] as HTMLElement | undefined;
      if (el && !flights.has(el.dataset.id!)) chosen.set(el, rectOf(el));
    }
    flip(
      lab.querySelectorAll<HTMLElement>('.card'),
      () => {
        for (const el of chosen.keys()) {
          const to = columns[Math.floor(Math.random() * 3)]!;
          to.insertBefore(el, [...to.children].filter((x) => x !== el)[Math.floor(Math.random() * 7)] ?? null);
        }
      },
      { skip: (x) => chosen.has(x) },
    );
    for (const [el, rect] of chosen) travel(el.dataset.id!, { from: { rect, node: el }, toEl: el, tag: 'Robot, ahora' });
  };
  const held = columns[1]!.children[3] as HTMLElement;
  const air = new Air(rectOf(held), held);
  let t = 0;
  const hand = run({
    step(dt) {
      t += dt;
      air.s.x.to = innerWidth / 2 + Math.sin(t * 2.1) * innerWidth * 0.35;
      air.s.y.to = innerHeight / 2 + Math.cos(t * 1.7) * innerHeight * 0.3;
      air.s.tilt.to = Math.max(-2.6, Math.min(2.6, air.s.x.v / 260));
      for (const s of Object.values(air.s)) s.step(dt);
      air.draw();
    },
  });
  const out = await measure(ms, async () => {
    const end = performance.now() + ms - 900;
    while (alive && performance.now() < end) {
      move();
      await wait(1100);
    }
  });
  alive = false;
  stop(hand);
  air.g.remove();
  await wait(1200);
  return { ...out, cards: lab.querySelectorAll('.card').length, ghosts: document.querySelectorAll('.ghost').length };
}

/** The detail grows with clip-path from a card, twenty times, without letting it finish. */
async function detail() {
  const panel = document.createElement('section');
  panel.style.cssText = 'position:fixed;inset:40px;background:var(--card);border-radius:18px;overflow:hidden;padding:30px;visibility:hidden';
  lab.append(panel);
  const root = createRoot(panel);
  const out = await measure(20 * 260 + 600, async () => {
    const s = new Spring(0, SPRING.room);
    const job = run({
      step(dt) {
        s.step(dt);
        const left = 1 - s.x;
        panel.style.visibility = s.x > 0.005 ? 'visible' : 'hidden';
        panel.style.clipPath = `inset(${left * 40}% ${left * 45}% round 18px)`;
      },
    });
    for (let i = 0; i < 20; i++) {
      if (i % 2 === 0) flushSync(() => root.render(<MarkdownView value={texts('0190a000-0000-7000-8000-000000000000').slice(0, 8).join('\n\n')} />));
      s.tune(i % 2 ? SPRING.quick : SPRING.room).to = i % 2 ? 0 : 1;
      await wait(260);
    }
    await wait(500);
    stop(job);
  });
  const closed = panel.style.visibility === 'hidden';
  root.unmount();
  panel.remove();
  return { ...out, closed };
}

async function start() {
  const url = platform.app ? await invoke<string | null>('lab_config') : new URLSearchParams(location.search).get('lab');
  if (!url) return;
  const config = (await (await fetch(`${url}/config`)).json()) as { board: string; token: string; seconds: number; label: string };
  document.documentElement.dataset.theme = theme();
  document.documentElement.dataset.os = platform.os;
  platform.ready(theme());
  const client = createClient({ url: config.board, token: config.token });
  configureFiles(client, config.board);
  configureUploads({ url: config.board, token: config.token });
  if (location.hash === '#edit') {
    // The editor as people use it, for tests with real keys and for trying things by hand.
    Object.assign(lab.style, { height: '100vh', padding: '60px 80px', background: 'var(--card)', maxWidth: '760px' });
    const saved = (window as unknown as { saved: string[] }).saved = [];
    createRoot(lab).render(
      <>
        <MarkdownEditor value="" label="Prueba" onChange={(v) => saved.push(v as never)} space="personal" onError={(e) => saved.push(String(e) as never)} />
        <Popups />
      </>,
    );
    return;
  }
  results.where = { label: config.label, app: platform.app, agent: navigator.userAgent, size: `${innerWidth}x${innerHeight}@${devicePixelRatio}`, visible: document.visibilityState, focus: document.hasFocus() };
  const step = async (name: string, work: () => Promise<unknown>) => {
    try {
      results[name] = await work();
    } catch (error) {
      results[name] = { error: String(error), stack: (error as Error).stack?.slice(0, 400) };
    }
    await fetch(`${url}/report`, { method: 'POST', body: JSON.stringify({ done: false, results }) });
  };
  const draw = async (w: number, h: number) => {
    const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
    const pen = canvas.getContext('2d')!;
    pen.fillStyle = '#2c63b0';
    pen.fillRect(0, 0, w, h);
    pen.fillStyle = '#fff';
    pen.fillRect(20, 20, w / 2, h / 3);
    return new File([await new Promise<Blob>((done) => canvas.toBlob((b) => done(b!), 'image/png'))], 'captura.png', { type: 'image/png' });
  };
  const upload = (file: File) => client.upload(file, { space: 'personal', name: file.name, alt: 'Captura' });
  let picture = '';
  let changes = 0;
  const hooks: EditorHooks = { changed: () => void changes++, moved() {}, key: () => false, space: 'personal', note: false, insertMenu() {}, tableMenu() {}, hintEverywhere: true, clash: { choose() {}, shown: new Set() } };
  const editor = async (value: string) => {
    const host = document.createElement('div');
    lab.append(host);
    const made = await buildEditor(host, value, () => true, 'Prueba', hooks);
    return { made, host, view: made.ctx.get(editorViewCtx), read: () => readEditor(made), close: () => (void made.destroy(), host.remove()) };
  };
  const paste = (view: { dom: HTMLElement }, fill: (data: DataTransfer) => void) => {
    const data = new DataTransfer();
    fill(data);
    view.dom.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  };

  await step('keychain', async () => {
    if (!platform.app) return 'browser';
    await platform.secureStore.write({ url: 'http://prueba', token: 'ñ-123' });
    const read = await platform.secureStore.read();
    await platform.secureStore.write(null);
    return { read: read?.token === 'ñ-123', deleted: (await platform.secureStore.read()) === null };
  });
  await step('upload', async () => {
    const file = await upload(await draw(640, 400));
    picture = file.id;
    return file.kind;
  });
  await step('roundTrip', async () => {
    const out: string[] = [];
    changes = 0;
    for (const [i, text] of texts(picture).entries()) {
      const e = await editor(text);
      await wait(30);
      if (e.read() !== text.trimEnd()) out.push(`${i}: ${JSON.stringify(e.read())} != ${JSON.stringify(text)}`);
      e.close();
    }
    return { different: out, changes };
  });
  await step('typing', async () => {
    const e = await editor('');
    e.view.focus();
    const typed = 'Canción del ñandú: ¿qué tal, pingüino? ¡Ya! 👍';
    const inserted = document.execCommand('insertText', false, typed);
    await wait(50);
    const first = e.read();
    e.view.dispatch(e.view.state.tr.insertText(' más'));
    undo(e.view.state, e.view.dispatch);
    const undone = e.read();
    redo(e.view.state, e.view.dispatch);
    const redone = e.read();
    e.view.dom.dispatchEvent(new InputEvent('beforeinput', { inputType: 'historyUndo', bubbles: true, cancelable: true }));
    const byMenu = e.read();
    e.close();
    return { inserted, same: first === typed, hidden: hiddenCharacter(first), undone, redone, byMenu };
  });
  await step('pasteImage', async () => {
    const e = await editor('Antes');
    e.view.dispatch(e.view.state.tr.setSelection(TextSelection.atEnd(e.view.state.doc)));
    const file = await draw(500, 300);
    paste(e.view, (data) => data.items.add(file));
    await wait(1500);
    const img = e.host.querySelector('img:not(.ProseMirror-separator)') as HTMLImageElement | null;
    const painted = !!img?.complete && img.naturalWidth === 500;
    const text = e.read();
    let at = -1;
    e.view.state.doc.descendants((n, pos) => void (n.type.name === 'image' && (at = pos)));
    e.view.dispatch(e.view.state.tr.setSelection(NodeSelection.create(e.view.state.doc, at)));
    const { dom, text: plain } = e.view.serializeForClipboard(e.view.state.selection.content());
    e.view.dispatch(e.view.state.tr.deleteSelection());
    const gone = !e.read().includes('attachment:');
    undo(e.view.state, e.view.dispatch);
    const back = e.read() === text;
    e.view.dispatch(e.view.state.tr.setSelection(TextSelection.atEnd(e.view.state.doc)));
    paste(e.view, (data) => {
      data.setData('text/html', dom.innerHTML);
      data.setData('text/plain', plain);
    });
    const twice = e.read().split('attachment:').length - 1;
    e.close();
    return { painted, text, gone, back, twice };
  });
  await step('table', async () => {
    const e = await editor('');
    insertBlock(e.view, newTable(e.view.state.schema), true);
    for (let i = 0; i < 3; i++) (e.host.querySelector('.t-row') as HTMLElement).click();
    const rows = e.host.querySelectorAll('tr').length;
    let n = 0;
    const cells: number[] = [];
    e.view.state.doc.descendants((node, pos) => void (node.type.name === 'paragraph' && node.content.size === 0 && e.view.state.doc.resolve(pos).depth > 1 && cells.push(pos + 1)));
    for (const pos of cells.reverse()) e.view.dispatch(e.view.state.tr.insertText(`c${n++}`, pos));
    const text = e.read();
    e.close();
    const again = await editor(text);
    const same = again.read() === text;
    again.close();
    return { rows, same, text };
  });
  await step('pasteMarkdown', async () => {
    const e = await editor('');
    paste(e.view, (data) => data.setData('text/plain', '## Plan​\n\n- [ ] **uno**\n- dos\n\n![x](https://example.com/a.png)'));
    const text = e.read();
    const html = e.host.innerHTML;
    e.close();
    return { text, heading: html.includes('<h2'), hidden: hiddenCharacter(text) };
  });
  await step('trap', async () => {
    await fetch(`${url}/hits`, { method: 'DELETE' });
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', '');
    frame.src = `${url}/trap`;
    frame.style.cssText = 'width:600px;height:300px';
    let messages = 0;
    const heard = () => void messages++;
    addEventListener('message', heard);
    const loaded = new Promise((done) => (frame.onload = () => done(true)));
    lab.prepend(frame);
    const shown = await Promise.race([loaded, wait(4000).then(() => false)]);
    await wait(5000);
    removeEventListener('message', heard);
    frame.remove();
    return { shown, messages, hits: await (await fetch(`${url}/hits`)).json() };
  });
  await step('scroll', async () => {
    const frames = await Promise.all(Array.from({ length: 10 }, (_, i) => client.upload(new Blob([`<style>body{font:20px sans-serif;background:linear-gradient(90deg,#eef,#fee)}div{padding:20px;border-radius:12px;background:#fff;margin:12px;box-shadow:0 8px 20px #0002}</style><h1>Marco ${i}</h1>${'<div>Una fila del marco</div>'.repeat(5)}`], { type: 'text/html' }), { space: 'personal', name: `marco-${i}.html`, alt: `Marco ${i}` })));
    lab.innerHTML = '';
    const page = document.createElement('div');
    page.style.cssText = 'height:100vh;overflow:auto;padding:40px;background:var(--card)';
    lab.append(page);
    const root = createRoot(page);
    const bodies = texts(picture);
    flushSync(() =>
      root.render(
        Array.from({ length: 30 }, (_, i) => (
          <div key={i} style={{ maxWidth: 640, margin: '0 auto 26px' }}>
            <MarkdownView value={`${bodies[i % 10]}\n\n${bodies[(i + 3) % 10]}`} />
            {i % 3 === 0 && (
              <div className="rich">
                <Media id={frames[i / 3]!.id} alt="Marco" />
              </div>
            )}
          </div>
        )),
      ),
    );
    await wait(1500);
    const out = await measure(8000, () => {
      const height = page.scrollHeight - page.clientHeight;
      const began = performance.now();
      const go = (now: number) => {
        const t = (now - began) / 8000;
        page.scrollTop = height * (0.5 - 0.5 * Math.cos(t * Math.PI * 4));
        if (t < 1) requestAnimationFrame(go);
      };
      requestAnimationFrame(go);
    });
    const loaded = page.querySelectorAll('iframe').length;
    root.unmount();
    return { ...out, frames_in_page: loaded, height: page.scrollHeight };
  });
  await step('detail', async () => {
    lab.innerHTML = '';
    return detail();
  });
  await step('board', () => board(config.seconds * 1000));
  (results.where as Record<string, unknown>).visibleAtEnd = document.visibilityState;
  await fetch(`${url}/report`, { method: 'POST', body: JSON.stringify({ done: true, results }) });
  document.title = 'done';
  if (platform.app) await invoke('lab_done');
}
void start();
