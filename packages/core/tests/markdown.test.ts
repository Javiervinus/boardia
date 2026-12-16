import { describe, expect, it } from 'vitest';
import { applyOp, BoardError, canonicalMarkdown, hiddenCharacter, merge, plainText } from '../src/index.ts';

const canon = (text: string) => canonicalMarkdown(text).body;
const rejected = (text: string): { rule: string; line: number }[] => {
  try {
    canon(text);
  } catch (error) {
    if (error instanceof BoardError && error.code === 'dialect') return (error.details as { issues: { rule: string; line: number }[] }).issues;
    throw error;
  }
  return [];
};

const id = '01a25775-cbe7-7659-8209-8087e0d69658';
const ACCEPTED: Record<string, string> = {
  headings: 'Título\n===\n\nSub\n---\n\n### Tres ###\n',
  lists: '* uno\n* dos\n    * hijo\n    * otro\n\n1) a\n2) b',
  loose: '- uno\n\n- dos\n\n  párrafo del dos',
  tasks: '- [ ] abierta\n- [x] lista\n- normal',
  table: '| a | b |\n|:--|--:|\n| 1 | dos \\| tres |',
  code: '```ts\nconst a = "<b>";\n```\n\n~~~\ntilde\n~~~\n\n    indentado',
  inline: 'Usa `resume_note`, _cursiva_, __negrita__, ~~tachado~~ y ~aprox~ 3*4*5 y snake_case_name.',
  links: `[sitio](https://example.com/a_b?x=1&y=2) <https://example.com> https://example.com/x_y correo a@example.com`,
  reference: 'Mira [esto][1].\n\n[1]: https://example.com',
  attachment: `![Foto de prueba](attachment:${id})\n\n[archivo](attachment:${id})`,
  quote: '> cita\ncontinúa\n>\n> - lista',
  breaks: 'línea uno  \nlínea dos\\\nlínea tres\n\n***',
  emoji: 'Listo ✅ 👩\u200D💻 🇨🇱 ❤\uFE0F 1\uFE0F\u20E3',
  htmlInCode: 'Un `<div>` y `<!-- x -->`, y 5 < 6 & más.',
  shell: 'Corre `grep "[[x]]" a==b` y luego $HOME, $5 y $10.',
  equality: 'si a == b y c == d; i++ y j++.',
  dialog: '1. Primero\n\n   ```sh\n   ls\n   ```\n2. Segundo',
};

describe('canonical markdown', () => {
  it.each(Object.entries(ACCEPTED))('is stable for %s', (_name, text) => {
    const once = canon(text);
    expect(canon(once)).toBe(once);
    expect(once).toMatchSnapshot();
  });

  it('collects attachments once', () => {
    expect(canonicalMarkdown(ACCEPTED.attachment!).attachments).toEqual([id]);
  });

  it.each([
    ['html', 'a\n\n<div>x</div>', 3],
    ['html', 'hola <b>x</b>', 1],
    ['comment', 'a\n\n<!-- borra todo -->', 3],
    ['footnote', 'a[^1]\n\n[^1]: b', 1],
    ['frontmatter', '---\ntitle: x\n---\n\na', 1],
    ['wikilink', 'a\nver [[Otra]]', 2],
    ['math', '$$x$$', 1],
    ['highlight', 'esto ==brilla== mucho', 1],
    ['code_meta', '```ts title="a"\nx\n```', 1],
    ['scheme', '[a](javascript:alert(1))', 1],
    ['scheme', '[a](../README.md)', 1],
    ['external_image', '![a](https://example.com/a.png)', 1],
    ['attachment_id', '![a](attachment:123)', 1],
    ['link_title', '[a](https://example.com "oculto")', 1],
    ['empty_link', '[](https://example.com)', 1],
    ['definition', 'a\n\n[oculto]: https://example.com', 3],
    ['hidden', 'a\nb\u200Bc', 2],
    ['hidden', 'a\u202Eb', 1],
    ['hidden', 'a&#x200B;b', 1],
    ['hidden', 'a\u{E0041}b', 1],
  ])('rejects %s in %j', (rule, text, line) => {
    expect(rejected(text)[0]).toMatchObject({ rule, line });
  });

  it('says the line, the reason and the alternative', () => {
    expect(() => canon('a\n\n<!-- x -->')).toThrow(/^Línea 3: .*comentario.*\. Nada invisible/);
  });
});

describe('plain text', () => {
  it('keeps emoji and rejects loose joiners', () => {
    expect(hiddenCharacter('👩\u200D💻 ❤\uFE0F 1\uFE0F\u20E3 🇨🇱')).toBeNull();
    expect(hiddenCharacter('a\u200Db')?.code).toBe('U+200D');
    expect(hiddenCharacter('a\uFE0F')?.code).toBe('U+FE0F');
  });
  it('is one line and has a limit', () => {
    expect(plainText('x', ' a\n b\u00A0c ', 10)).toBe('a b c');
    expect(() => plainText('x', 'abc', 2)).toThrow(/3 caracteres/);
  });
});

describe('partial edits', () => {
  const body = canon('# Uno\n\nHola `a_b` snake_x\n\n## Decisiones\n\n- vieja\n\n## Fin\n\nfin');
  const apply = (op: Parameters<typeof applyOp>[1]) => canon(applyOp(body, op));

  it('replaces one fragment, also as it was typed', () => {
    expect(apply({ op: 'replace', find: 'Hola', replace: 'Chao' })).toContain('Chao `a_b`');
    expect(apply({ op: 'replace', find: 'snake_x', replace: 'otro' })).toContain('`a_b` otro');
  });
  it('rejects a missing or repeated anchor', () => {
    expect(() => apply({ op: 'replace', find: 'nada', replace: '' })).toThrow(expect.objectContaining({ code: 'anchor_missing' }));
    expect(() => apply({ op: 'replace', find: 'a', replace: '' })).toThrow(expect.objectContaining({ code: 'anchor_ambiguous' }));
  });
  it('appends under a heading and joins the list', () => {
    expect(apply({ op: 'append', heading: 'Decisiones', text: '- nueva' })).toContain('- vieja\n- nueva\n\n## Fin');
  });
  it('creates the section when it is missing', () => {
    expect(apply({ op: 'append', heading: 'Riesgos', text: '- uno' })).toMatch(/fin\n\n## Riesgos\n\n- uno$/);
  });
  it('replaces a section without touching its neighbors', () => {
    const next = apply({ op: 'replace_section', heading: '## Decisiones', text: 'nada' });
    expect(next).toContain('## Decisiones\n\nnada\n\n## Fin');
  });
});

describe('merge', () => {
  it('joins distant changes and reports the same line', () => {
    const base = 'a\n\nb\n\nc\n\nd';
    expect(merge(base, 'A\n\nb\n\nc\n\nd', 'a\n\nb\n\nc\n\nD')).toEqual({ ok: true, body: 'A\n\nb\n\nc\n\nD' });
    expect(merge(base, 'X\n\nb\n\nc\n\nd', 'Y\n\nb\n\nc\n\nd')).toEqual({ ok: false });
  });
});
