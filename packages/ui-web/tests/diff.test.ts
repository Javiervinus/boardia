import { parseMarkdown } from '@task-board/core';
import type { Nodes } from 'mdast';
import { describe, expect, it } from 'vitest';
import { diffTree, runs } from '../src/diff.ts';

/** `[+new+]` and `[-old-]`, to read the result at a glance. */
const show = (node: Nodes | { type: string }): string => {
  const n = node as unknown as { type: string; kind?: string; value?: string; runs?: { kind: string; text: string }[]; children?: Nodes[] };
  const mark = (kind: string | undefined, text: string) => (kind === 'ins' ? `[+${text}+]` : kind === 'del' ? `[-${text}-]` : text);
  if (n.runs) return `{${n.runs.map((r) => mark(r.kind, r.text)).join('')}}`;
  const inner = (n.children ?? []).map(show).join(['root', 'list', 'table', 'tableRow'].includes(n.type) ? ' / ' : '');
  return n.type === 'changed' ? mark(n.kind, inner) : n.type === 'strong' ? `*${inner}*` : (n.value ?? inner);
};
const diff = (a: string, b: string) => show(diffTree(parseMarkdown(a), parseMarkdown(b)));

describe('diff', () => {
  it('works word by word and joins short words between changes', () => {
    expect(runs('sale el lunes', 'sale el martes')).toEqual([
      { kind: 'same', text: 'sale el ' },
      { kind: 'del', text: 'lunes' },
      { kind: 'ins', text: 'martes' },
    ]);
    expect(runs('casa y perro', 'mesa y gato').map((r) => r.kind)).toEqual(['del', 'ins']);
  });
  it('keeps the format of what changed', () => {
    expect(diff('Cuesta **diez pesos** hoy', 'Cuesta **doce pesos** hoy')).toBe('Cuesta [-*diez*-][+*doce*+]* pesos* hoy');
  });
  it('tells edited, new and gone pieces apart', () => {
    expect(diff('Uno queda igual\n\nDos se va\n\nTres cambia de nombre', 'Uno queda igual\n\nTres cambia de color\n\nNuevo')).toBe('Uno queda igual / [-Dos se va-] / Tres cambia de [-nombre-][+color+] / [+Nuevo+]');
  });
  it('goes into lists, tables and code', () => {
    expect(diff('- a\n- b', '- a\n- b\n- c')).toBe('a / b / [+c+]');
    expect(diff('- [ ] a\n- [ ] b', '- [x] a\n- [ ] b')).toBe('[+a+] / b');
    expect(diff('| x | y |\n| - | - |\n| plan | 1 |', '| x | y |\n| - | - |\n| plan | 2 |')).toBe('x / y / plan / [-1-][+2+]');
    expect(diff('```\nlet a = 1\n```', '```\nlet a = 2\n```')).toBe('{let a = [-1-][+2+]}');
  });
  it('is quick with a long page', () => {
    const body = (word: string) => Array.from({ length: 400 }, (_, i) => `Parrafo ${i} con ${i % 9 ? 'algo' : word} y unas cuantas palabras mas para llenar`).join('\n\n');
    const [a, b] = [parseMarkdown(body('antes')), parseMarkdown(body('despues'))];
    const start = performance.now();
    diffTree(a, b);
    expect(performance.now() - start).toBeLessThan(150);
  });
});
