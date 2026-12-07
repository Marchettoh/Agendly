import { describe, expect, it } from 'vitest';
import { describeRule, nextOccurrence, occurrences, toRRule } from '../functions/src/shared/recurrence';
import { nextReminder } from '../functions/src/reminders';
import { nextReminderAt } from '../src/lib/items';

describe('ricorrenze complete', () => {
  it('annuale: compleanni, anche il 29 febbraio', () => {
    expect(occurrences('2024-02-29', 'yearly', '2025-01-01', '2028-12-31')).toEqual(['2025-02-28', '2026-02-28', '2027-02-28', '2028-02-29']);
    expect(occurrences('1990-06-15', 'yearly', '2026-01-01', '2027-12-31')).toEqual(['2026-06-15', '2027-06-15']);
  });

  it('ogni N e giorni della settimana', () => {
    expect(occurrences('2026-12-07', { recurrence: 'weekly', repeatEvery: 2, repeatDays: [1, 4] }, '2026-12-01', '2027-01-10')).toEqual(['2026-12-07', '2026-12-10', '2026-12-21', '2026-12-24', '2027-01-04', '2027-01-07']);
    expect(occurrences('2026-01-15', { recurrence: 'monthly', repeatEvery: 3 }, '2026-01-01', '2026-12-31')).toEqual(['2026-01-15', '2026-04-15', '2026-07-15', '2026-10-15']);
    expect(occurrences('2026-11-09', { recurrence: 'daily', repeatEvery: 3 }, '2026-11-12', '2026-11-20')).toEqual(['2026-11-12', '2026-11-15', '2026-11-18']);
  });

  it('data di fine ed eccezioni', () => {
    const rule = { recurrence: 'weekly' as const, repeatUntil: '2026-12-31', skipDates: ['2026-12-24'] };
    expect(occurrences('2026-12-03', rule, '2026-12-01', '2027-02-01')).toEqual(['2026-12-03', '2026-12-10', '2026-12-17', '2026-12-31']);
    expect(nextOccurrence('2026-12-03', rule, '2026-12-31')).toBeNull();
  });

  it('descrizione e RRULE', () => {
    expect(describeRule({ recurrence: 'yearly' }, '1990-06-15')).toBe('Ogni anno, il 15/6');
    expect(toRRule({ recurrence: 'monthly', repeatEvery: 2, repeatUntil: '2027-01-31' })).toBe('FREQ=MONTHLY;INTERVAL=2;UNTIL=20270131');
  });
});

describe('più promemoria per impegno', () => {
  const base = { title: 'Visita', date: '2026-12-10', time: '15:00', timezone: 'Europe/Rome', status: 'da_fare', recurrence: 'none' as const, priority: 'media' as const, remindAt: null, startAt: null as never };

  it('server: avvisa prima 1 giorno prima, poi 15 minuti prima, poi basta', () => {
    const item = { ...base, reminderMinutes: 15, extraReminders: [1440] };
    const first = nextReminder(item, new Date('2026-12-01T00:00:00Z'))!;
    expect(first).toMatchObject({ date: '2026-12-10', offset: 1440 });
    expect(first.at.toISOString()).toBe('2026-12-09T14:00:00.000Z');
    const second = nextReminder(item, first.at)!;
    expect(second.offset).toBe(15);
    expect(second.at.toISOString()).toBe('2026-12-10T13:45:00.000Z');
    expect(nextReminder(item, second.at)).toBeNull();
  });

  it('app e server calcolano lo stesso prossimo promemoria, anche con ricorrenze', () => {
    const item = { ...base, reminderMinutes: 30, extraReminders: [10080], recurrence: 'weekly' as const, repeatDays: [4], skipDates: ['2026-12-17'] };
    const now = new Date('2026-12-10T15:00:00Z');
    const server = nextReminder(item, now)!;
    const app = nextReminderAt({ ...item, status: 'da_fare' }, now)!;
    expect(app.at.toISOString()).toBe(server.at.toISOString());
    expect(app.offset).toBe(server.offset);
    // Il 17 è saltato: la settimana prima del 24 scatta il 17 alle 15:00
    expect(server).toMatchObject({ date: '2026-12-24', offset: 10080 });
  });
});
