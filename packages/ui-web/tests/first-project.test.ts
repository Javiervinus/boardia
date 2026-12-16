import type { Space } from '@task-board/core';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';

Object.assign(globalThis, {
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  window: globalThis,
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  document: { documentElement: { dataset: {} }, addEventListener() {}, removeEventListener() {}, getElementById: () => null, querySelector: () => null, fonts: undefined },
  addEventListener() {},
  removeEventListener() {},
});

const { SpaceField } = await import('../src/ui/Connect.tsx');
const { S } = await import('../src/store.ts');

const space = (slug: string, agents_can_read = true) => ({ id: `id-${slug}`, slug, name: slug, agents_can_read }) as Space;
const chosen = (...spaces: Space[]) => {
  S.spaces = spaces;
  return /<option value="id-([^"]+)" selected/.exec(renderToStaticMarkup(createElement(SpaceField)))?.[1];
};

it('offers the first project a folder that the agents see, whatever the order', () => {
  expect(chosen(space('company', false), space('freelance'), space('personal'))).toBe('personal');
  expect(chosen(space('company', false), space('freelance'), space('personal', false))).toBe('freelance');
  expect(chosen(space('company', false), space('personal', false))).toBe('personal');
});
