import { describe, expect, it } from 'vitest';
import { buildCalendar, escapeText, foldLine } from '../src/lib/ics';

const base = { id: 'a1', title: 'Dentista', description: '', date: '2026-03-29', time: '10:00', timezone: 'Europe/Rome', recurrence: 'none' as const, status: 'da_fare' as const };

describe('esportazione iCalendar', () => {
  it('mantiene l’ora locale col fuso e aggiunge un’ora di durata di default', () => {
    const ics = buildCalendar([base]);
    expect(ics).toContain('DTSTART;TZID=Europe/Rome:20260329T100000');
    expect(ics).toContain('DTEND;TZID=Europe/Rome:20260329T110000');
    expect(ics).toContain('UID:a1@agendly.app');
    expect(ics.endsWith('END:VCALENDAR\r\n')).toBe(true);
  });

  it('gestisce gli impegni senza orario e su più giorni come giornate intere', () => {
    const ics = buildCalendar([{ ...base, time: null, endDate: '2026-03-31' }]);
    expect(ics).toContain('DTSTART;VALUE=DATE:20260329');
    expect(ics).toContain('DTEND;VALUE=DATE:20260401');
  });

  it('esporta le ricorrenze dalla prima occorrenza', () => {
    const ics = buildCalendar([{ ...base, recurrence: 'weekly', anchorDate: '2026-01-04' }]);
    expect(ics).toContain('RRULE:FREQ=WEEKLY');
    expect(ics).toContain('DTSTART;TZID=Europe/Rome:20260104T100000');
  });

  it('esegue l’escape del testo e spezza le righe lunghe', () => {
    expect(escapeText('a, b; c\\nd\n')).toBe('a\\, b\\; c\\\\nd\\n');
    const folded = foldLine('X'.repeat(160));
    expect(folded.split('\r\n').every((l) => l.length <= 76)).toBe(true);
  });
});
