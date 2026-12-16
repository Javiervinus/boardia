import { describe, expect, it } from 'vitest';
import { distance, field, near, parseQuery, passes, rank, stem, wordsOf } from '../src/find.ts';

const projects = [
  { id: 'p1', names: ['El Faro', 'FARO', 'Faro viejo'] },
  { id: 'p2', names: ['Club de Lectura', 'CDL'] },
];
// A Thursday at noon: the week started on Monday 7.
const now = new Date(2026, 11, 10, 12);

describe('words to look for', () => {
  it('counts a swap of two letters as one slip', () => {
    expect(distance('pagos', 'pgaos', 2)).toBe(1);
    expect(distance('factura', 'fatcura', 1)).toBe(1);
    expect(distance('casa', 'perro', 1)).toBe(2);
  });

  it('forgives a slip in long words, also at the start of a longer word', () => {
    expect(near('facutra', 'facturacion')).toBe(true);
    expect(near('telefno', 'telefono')).toBe(true);
    expect(near('sol', 'sal')).toBe(false);
    expect(near('2024', '2025')).toBe(false);
  });

  it('reads filters in words and keeps the rest', () => {
    expect(parseQuery('tareas bloqueadas de El Faro', projects, now)).toMatchObject({ words: [], filters: { blocked: true, project: 'p1' } });
    expect(parseQuery('pagos para lanzar', projects, now)).toMatchObject({ words: ['pagos'], filters: { launch: true } });
    expect(parseQuery('pendientes del CDL', projects, now).filters).toEqual({ open: true, project: 'p2' });
    expect(parseQuery('de Faro viejo', projects, now).filters).toEqual({ project: 'p1' });
    expect(parseQuery('el faro de noche', projects, now)).toMatchObject({ words: ['el', 'faro', 'de', 'noche'], filters: {} });
  });

  it('reads which tasks are started and which are still to do', () => {
    expect(parseQuery('empezadas de El Faro', projects, now).filters).toEqual({ started: true, project: 'p1' });
    expect(parseQuery('tareas en curso', projects, now)).toMatchObject({ words: [], filters: { started: true } });
    expect(parseQuery('en marcha', projects, now).filters).toEqual({ started: true });
    expect(parseQuery('por hacer', projects, now).filters).toEqual({ todo: true });
    expect(parseQuery('sin empezar', projects, now).filters).toEqual({ todo: true });
  });

  it('reads when it was finished', () => {
    const week = parseQuery('hechas esta semana', projects, now).filters.done!;
    expect(new Date(week.since!)).toEqual(new Date(2026, 11, 7));
    expect(week.until).toBeNull();
    const last = parseQuery('terminadas la semana pasada', projects, now).filters.done!;
    expect([new Date(last.since!), new Date(last.until!)]).toEqual([new Date(2026, 10, 30), new Date(2026, 11, 7)]);
    expect(parseQuery('cerradas', projects, now).filters.done).toEqual({ since: null, until: null });
  });

  it('applies the filters to a task', () => {
    const task = { project_id: 'p1', blocked: true, for_launch: false, category: 'todo', closed_at: null };
    expect(passes(task, { blocked: true, project: 'p1' })).toBe(true);
    expect(passes(task, { launch: true })).toBe(false);
    const done = { ...task, blocked: false, category: 'done', closed_at: new Date(2026, 11, 8).toISOString() };
    expect(passes(done, parseQuery('hechas esta semana', projects, now).filters)).toBe(true);
    expect(passes(done, parseQuery('hechas la semana pasada', projects, now).filters)).toBe(false);
    // A task to do with a part of it moving counts as started, not as to do.
    expect(passes(task, { started: true })).toBe(false);
    expect(passes({ ...task, started: true }, { started: true })).toBe(true);
    expect(passes({ ...task, started: true }, { todo: true })).toBe(false);
    expect(passes({ ...task, category: 'doing' }, { started: true })).toBe(true);
    expect(passes({ ...task, category: 'doing' }, { todo: true })).toBe(false);
    expect(passes(task, { todo: true })).toBe(true);
  });
});

describe('roots of words', () => {
  const root = (text: string) => wordsOf(text).map(stem);

  it('gives the singular and the plural the same root', () => {
    expect(stem('vuelos')).toBe(stem('vuelo'));
    expect(root('camiones')).toEqual(root('camión'));
    expect(root('teléfonos')).toEqual(root('teléfono'));
    expect(root('luces')).toEqual(root('luz'));
    expect(root('reuniones')).toEqual(root('reunión'));
  });

  it('and the common derived words too', () => {
    expect(root('conciliación')).toEqual(root('conciliar'));
    expect(root('facturación')).toEqual(root('facturas'));
    expect(root('reservación')).toEqual(root('reserva'));
  });

  it('leaves short words and numbers alone', () => {
    expect(stem('mes')).toBe('mes');
    expect(stem('2024')).toBe('2024');
    expect(stem('api')).toBe('api');
  });
});

describe('ranking', () => {
  const items = ['Pagar la factura del dominio', 'Llamar al contador', 'Factura de luz'];
  const look = (words: string[]) => rank(items, (x) => [field(x, 3)], words);

  it('first every word as written', () => {
    expect(look(['factura'])).toMatchObject({ hits: [{ item: 'Pagar la factura del dominio', found: 1 }, { item: 'Factura de luz', found: 1 }], some: false });
    expect(look(['luz', 'fac']).hits.map((x) => x.item)).toEqual(['Factura de luz']);
  });

  it('then forgiving slips', () => {
    expect(look(['fatcura', 'dominoi']).hits.map((x) => x.item)).toEqual(['Pagar la factura del dominio']);
  });

  it('finds the plural by the singular and back, with or without accents', () => {
    const trips = ['Reservar vuelos a Quito', 'Revisar el camión', 'Pagar los teléfonos', 'Conciliación bancaria'];
    const find = (words: string[]) => rank(trips, (x) => [field(x, 3)], words).hits.map((x) => x.item);
    expect(find(['vuelo'])).toEqual(['Reservar vuelos a Quito']);
    expect(find(wordsOf('camiones'))).toEqual(['Revisar el camión']);
    expect(find(wordsOf('teléfono'))).toEqual(['Pagar los teléfonos']);
    expect(find(wordsOf('conciliar'))).toEqual(['Conciliación bancaria']);
    // The word as written still comes first.
    const both = rank(['Un vuelo', 'Dos vuelos'], (x) => [field(x, 3)], ['vuelos']).hits.map((x) => x.item);
    expect(both).toEqual(['Dos vuelos', 'Un vuelo']);
  });

  it('then with some of the words, and says so', () => {
    expect(look(['factura', 'agua'])).toMatchObject({ hits: [{ found: 1 }, { found: 1 }], some: true });
    expect(look(['agua', 'gas', 'contador']).hits).toEqual([]);
  });
});
