import { expect, it } from 'vitest';
import { joinFound } from '../src/found.ts';

type Item = { title: string; meant?: boolean; icon?: string };
const keyOf = (x: Item) => x.title;
const word = (title: string): Item => ({ title });
const meant = (title: string): Item => ({ title, meant: true });

it('keeps the words first when every one was found, and adds only what the meaning finds', () => {
  const { list, byServer } = joinFound({ list: [word('Vuelos a Quito')], some: false }, [word('Vuelos a Quito'), meant('Pasaje de avión')], keyOf, 8);
  expect(list.map(keyOf)).toEqual(['Vuelos a Quito', 'Pasaje de avión']);
  expect(byServer).toBe(false);
});

it('follows the server when only some words were found: what is meant goes first, chance words stay out', () => {
  const here = { list: [word('Llantas de la tienda'), word('Mapa de la tienda'), { title: 'Nueva tarea', icon: 'plus' }], some: true };
  const { list, byServer } = joinFound(here, [meant('Factura del contador'), word('Mapa de la tienda')], keyOf, 8);
  expect(list.map(keyOf)).toEqual(['Factura del contador', 'Mapa de la tienda', 'Nueva tarea']);
  expect(byServer).toBe(true);
});

it('shows the words found here while the server has not answered, or has no search by meaning', () => {
  const here = { list: [word('Llantas de la tienda')], some: true };
  expect(joinFound(here, null, keyOf, 8).list.map(keyOf)).toEqual(['Llantas de la tienda']);
  // The server answered and found nothing near: nothing of chance is shown.
  expect(joinFound(here, [], keyOf, 8).list).toEqual([]);
});

it('never shows more than fits', () => {
  const many = Array.from({ length: 12 }, (_, i) => meant(`Tarea ${i}`));
  expect(joinFound({ list: [], some: true }, many, keyOf, 8).list).toHaveLength(8);
});
