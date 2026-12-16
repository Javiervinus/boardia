import { describe, expect, it } from 'vitest';
import { BEFORE_DAYS, dayOf, dueGroup, lateText, parseDue, remindersBetween, whenText } from '../src/due.ts';

// The board's day is the one of Ecuador. Moments are read in its zone, and «today» is always given.
process.env.TZ = 'America/Guayaquil';
/** A Friday. */
const TODAY = '2026-12-11';
const due = (text: string, today = TODAY) => parseDue(text, today).due_date;

describe('dates in words', () => {
  it('reads a day of the month, this month or the next one', () => {
    expect(parseDue('Pagar la tarjeta antes del 15', TODAY)).toEqual({ due_date: '2026-12-15', title: 'Pagar la tarjeta', phrase: 'antes del 15', has_time: false });
    expect(BEFORE_DAYS).toBe(0);
    expect(parseDue('Entregar el informe hasta el 15', TODAY)).toMatchObject({ due_date: '2026-12-15', title: 'Entregar el informe' });
    expect(due('Pagar la luz el 11')).toBe('2026-12-11');
    expect(due('Pagar la luz el 5')).toBe('2027-01-05');
    expect(due('Pagar el agua para el 31')).toBe('2026-12-31');
    // A month without that day is skipped.
    expect(due('Cobrar el 30', '2027-01-31')).toBe('2027-03-30');
  });

  it('reads a day with its month, this year or the next one', () => {
    expect(parseDue('Renovar el pasaporte el 15 de enero', TODAY)).toMatchObject({ due_date: '2027-01-15', title: 'Renovar el pasaporte' });
    expect(due('Reservar el 15 de diciembre')).toBe('2026-12-15');
    expect(due('Reservar el 11 de diciembre')).toBe('2026-12-11');
    expect(due('Revisión 10 de diciembre')).toBe('2027-12-10');
    expect(due('Vacuna el 3 de marzo de 2028')).toBe('2028-03-03');
    expect(due('Cumpleaños 1º de setiembre')).toBe('2027-09-01');
    expect(due('Nada el 31 de febrero')).toBeNull();
  });

  it('reads a weekday as the next one, and today as the one of next week', () => {
    expect(parseDue('Pagar el seguro del auto el viernes', TODAY)).toMatchObject({ due_date: '2026-12-18', title: 'Pagar el seguro del auto' });
    expect(due('Llamar al banco el lunes')).toBe('2026-12-14');
    expect(due('Lavar el auto el sabado')).toBe('2026-12-12');
    expect(due('Ir al mercado este miércoles')).toBe('2026-12-16');
    expect(due('Ver al contador el jueves que viene')).toBe('2026-12-17');
  });

  it('reads today, tomorrow and the day after', () => {
    expect(parseDue('Comprar pan hoy', TODAY)).toMatchObject({ due_date: TODAY, title: 'Comprar pan' });
    expect(due('Comprar pan mañana')).toBe('2026-12-12');
    expect(due('Comprar pan para manana')).toBe('2026-12-12');
    expect(parseDue('Comprar pan pasado mañana', TODAY)).toMatchObject({ due_date: '2026-12-13', title: 'Comprar pan' });
    // A time of the day is not tomorrow.
    expect(parseDue('Correr por la mañana', TODAY)).toMatchObject({ due_date: null, title: 'Correr por la mañana', phrase: null });
  });

  it('reads next week as its Monday and the end of the month as its last day', () => {
    expect(parseDue('Ordenar el garaje la semana que viene', TODAY)).toMatchObject({ due_date: '2026-12-14', title: 'Ordenar el garaje' });
    expect(due('Ordenar el garaje la próxima semana')).toBe('2026-12-14');
    expect(due('Ordenar el garaje la semana que viene', '2026-12-14')).toBe('2026-12-21');
    expect(parseDue('Pagar el arriendo a fin de mes', TODAY)).toMatchObject({ due_date: '2026-12-31', title: 'Pagar el arriendo' });
    expect(due('Pagar el arriendo fin de mes', '2027-02-03')).toBe('2027-02-28');
  });

  it('keeps an hour in the text and only says it is there', () => {
    expect(parseDue('Dentista el viernes a las 10', TODAY)).toEqual({ due_date: '2026-12-18', title: 'Dentista a las 10', phrase: 'el viernes', has_time: true });
    expect(parseDue('Llamar a Ana 18:30', TODAY)).toMatchObject({ due_date: null, has_time: true });
    expect(parseDue('Reunión mañana 9am', TODAY)).toMatchObject({ due_date: '2026-12-12', has_time: true });
    expect(parseDue('Pagar la tarjeta antes del 15', TODAY).has_time).toBe(false);
    // An hour or a bigger number is not a day.
    expect(due('Turno el 10:30')).toBeNull();
    expect(due('Pagar el 2do pago')).toBeNull();
  });

  it('does not read again what he took out', () => {
    expect(parseDue('Pagar la tarjeta antes del 15', TODAY, 'antes del 15')).toMatchObject({ due_date: null, title: 'Pagar la tarjeta antes del 15' });
  });

  it('gives the day of the board in its zone', () => {
    expect(dayOf(new Date('2026-12-12T03:00:00Z'), 'America/Guayaquil')).toBe('2026-12-11');
    expect(dayOf(new Date('2026-12-12T05:00:00Z'), 'America/Guayaquil')).toBe('2026-12-12');
    expect(dayOf(new Date('2026-12-12T03:00:00Z'))).toBe('2026-12-11');
  });
});

describe('the list by date', () => {
  const task = (due_date: string | null, category = 'todo') => ({ category, due_date });
  it('groups by date, with this week up to Sunday', () => {
    expect(dueGroup(task('2026-12-10'), TODAY)).toBe('late');
    expect(dueGroup(task(TODAY), TODAY)).toBe('today');
    expect(dueGroup(task('2026-12-13'), TODAY)).toBe('week');
    expect(dueGroup(task('2026-12-14'), TODAY)).toBe('later');
    expect(dueGroup(task(null), TODAY)).toBe('none');
    expect(dueGroup(task('2026-12-10', 'done'), TODAY)).toBe('done');
    expect(dueGroup(task('2026-12-10', 'canceled'), TODAY)).toBeNull();
    // On a Sunday, this week is only today.
    expect(dueGroup(task('2026-12-14'), '2026-12-13')).toBe('later');
  });

  it('says when it fell due and when it falls due', () => {
    expect(lateText('2026-12-10', TODAY)).toBe('Venció ayer');
    expect(lateText('2026-12-05', TODAY)).toBe('Venció el sábado');
    expect(lateText('2026-11-27', TODAY)).toBe('Venció el 27 de noviembre');
    expect(whenText(TODAY, TODAY)).toBe('hoy');
    expect(whenText('2026-12-12', TODAY)).toBe('mañana');
    expect(whenText('2026-12-16', TODAY)).toBe('el miércoles');
    expect(whenText('2027-01-15', TODAY)).toBe('el 15 de enero de 2027');
  });
});

describe('reminders', () => {
  const tasks = [
    { key: 'VIDA-1', category: 'todo', due_date: '2026-12-12' },
    { key: 'VIDA-2', category: 'doing', due_date: TODAY },
    { key: 'VIDA-3', category: 'done', due_date: '2026-12-12' },
    { key: 'VIDA-4', category: 'todo', due_date: null },
    { key: 'VIDA-5', category: 'todo', due_date: '2026-12-12', archived_at: '2026-12-10T10:00:00.000Z' },
  ];
  const at = (local: string) => new Date(`${local}-05:00`);

  it('comes on the eve and on the morning of the day, in the board zone', () => {
    const day = remindersBetween(tasks, { since: at('2026-12-11T00:00:00'), until: at('2026-12-11T23:59:59') });
    expect(day.map((x) => [x.task.key, x.kind, x.at])).toEqual([
      ['VIDA-2', 'morning', '2026-12-11T13:00:00.000Z'],
      ['VIDA-1', 'eve', '2026-12-12T00:00:00.000Z'],
    ]);
    // Each one once: the window starts after the last look.
    expect(remindersBetween(tasks, { since: at('2026-12-11T08:00:00'), until: at('2026-12-11T18:59:00') })).toEqual([]);
  });

  it('stays quiet while the list is hidden on that computer', () => {
    expect(remindersBetween(tasks, { since: at('2026-12-11T00:00:00'), until: at('2026-12-11T23:59:59'), hidden: true })).toEqual([]);
  });
});
