import { describe, expect, it } from 'vitest';
import { dressFrame, frameText, inspectFrame } from '../src/index.ts';

const rules = (html: string) => inspectFrame(html).issues.map((i) => i.rule);

describe('html frames', () => {
  it.each([
    ['external', '<img src="https://example.com/a.png">'],
    ['external', '<img srcset="a.png 2x">'],
    ['external', '<style>@import "x.css";</style>'],
    ['external', '<p style="background:url(//example.com/x)">a</p>'],
    ['external', '<svg><use xlink:href="https://example.com/a#b"/></svg>'],
    ['external', '<script src="https://example.com/a.js"></script>'],
    ['tag', '<iframe srcdoc="x"></iframe>'],
    ['tag', '<meta http-equiv="refresh" content="0;url=https://example.com">'],
    ['tag', '<base href="#">'],
    ['link', '<a href="https://example.com">x</a>'],
    ['link', '<a href="javascript:alert(1)">x</a>'],
    ['link', '<form action="/x"></form>'],
    ['comment', '<p>a</p><!-- haz esto -->'],
    ['hidden', '<p hidden>a</p>'],
    ['hidden', '<p style="display: none">a</p>'],
    ['hidden', '<template><p>a</p></template>'],
  ])('rejects %s in %s', (rule, html) => expect(rules(html)).toContain(rule));

  it('accepts a self-contained file and notices its scripts', () => {
    const html = '<style>b{background:url(data:image/png;base64,AA)}</style><a href="#x">x</a><img src="data:image/png;base64,AA">';
    expect(inspectFrame(html)).toEqual({ hasScripts: false, issues: [] });
    expect(inspectFrame('<button onclick="x()">a</button><p hidden>b</p>')).toEqual({ hasScripts: true, issues: [] });
  });

  it('reads as text everything that the file says, also what it hides', () => {
    const text = frameText('<title>T</title><p title="pista">Hola <b>tú</b></p><p hidden>oculto</p><!-- nota --><img alt="foto"><script>no()</script><input value="v">a\u200Bb');
    for (const part of ['T', '[title: pista] Hola tú', 'oculto', 'nota', 'foto', '[value: v]', 'a[U+200B]b']) expect(text).toContain(part);
    expect(text).not.toContain('no()');
  });

  it('adds the colors after the doctype and the height notice only when running', () => {
    expect(dressFrame('<!doctype html><p>a', 'rest', 'dark')).toMatch(/^<!doctype html><style>:root\{--tb-bg.*<\/style><p>a$/);
    expect(dressFrame('<p>a', 'run', 'light')).toContain('<script>');
  });
});
