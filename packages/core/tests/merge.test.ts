import { describe, expect, it } from 'vitest';
import { mergeKeeping } from '../src/merge.ts';

const page = (...parts: string[]) => parts.join('\n\n');

describe('mergeKeeping', () => {
  it('joins different paragraphs without a clash', () => {
    expect(mergeKeeping(page('a', 'b', 'c'), page('a mine', 'b', 'c'), page('a', 'b', 'c theirs'))).toEqual({ body: page('a mine', 'b', 'c theirs'), clashes: [] });
  });
  it('keeps his text in the same paragraph and hands over the other', () => {
    const { body, clashes } = mergeKeeping(page('# T', 'one two', 'end'), page('# T', 'one two mine', 'end'), page('# T', 'one theirs two', 'end now'));
    expect(body).toBe(page('# T', 'one two mine', 'end now'));
    expect(clashes).toEqual([{ line: 2, count: 1, base: 'one two', mine: 'one two mine', theirs: 'one theirs two' }]);
  });
  it('takes a wrapped paragraph as one piece', () => {
    const { body, clashes } = mergeKeeping('one\ntwo\nthree', 'one\ntwo mine\nthree', 'one\ntwo theirs\nthree');
    expect(body).toBe('one\ntwo mine\nthree');
    expect(clashes[0]).toMatchObject({ line: 0, count: 3, theirs: 'one\ntwo theirs\nthree' });
  });
  it('takes neighbour items and rows apart', () => {
    expect(mergeKeeping('- a\n- b\n- c', '- a mine\n- b\n- c', '- a\n- b theirs\n- c')).toEqual({ body: '- a mine\n- b theirs\n- c', clashes: [] });
    const both = mergeKeeping('- a\n- b', '- a mine\n- b', '- a theirs\n- b too');
    expect(both.body).toBe('- a mine\n- b too');
    expect(both.clashes).toHaveLength(1);
  });
  it('keeps two things added in the same place', () => {
    expect(mergeKeeping('a', page('a', 'mine'), page('a', 'theirs'))).toEqual({ body: page('a', 'mine', 'theirs'), clashes: [] });
    expect(mergeKeeping('- a', '- a\n- mine', '- a theirs').body).toBe('- a theirs\n- mine');
    expect(mergeKeeping('', 'mine', 'theirs').body).toBe(page('mine', 'theirs'));
  });
  it('lets text win over deletion', () => {
    expect(mergeKeeping(page('a', 'b', 'c'), page('a', 'c'), page('a', 'b more', 'c')).body).toContain('b more');
    expect(mergeKeeping(page('a', 'b', 'c'), page('a', 'b more', 'c'), page('a', 'c')).body).toBe(page('a', 'b more', 'c'));
  });
  it('never splits a block of code', () => {
    const code = (x: string) => page('a', `\`\`\`\n${x}\n\n- z\n\`\`\``, 'b');
    const { body, clashes } = mergeKeeping(code('x'), code('mine'), code('theirs'));
    expect(body).toBe(code('mine'));
    expect(clashes[0]).toMatchObject({ line: 2, count: 5 });
  });
});
