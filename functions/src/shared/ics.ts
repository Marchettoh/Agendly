import { toRRule, type Frequency } from './recurrence';

/**
 * Esporta impegni in formato iCalendar (RFC 5545), leggibile da Google Calendar,
 * Apple Calendario e Outlook. Gli orari restano nel fuso in cui sono stati creati
 * (TZID), così le ricorrenze mantengono l'ora locale anche con l'ora legale.
 */

export function escapeText(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

/** Spezza le righe oltre i 75 caratteri come richiesto dallo standard. */
export function foldLine(line: string): string {
  const parts: string[] = [];
  let rest = line;
  while (rest.length > 75) {
    parts.push(rest.slice(0, 75));
    rest = ' ' + rest.slice(75);
  }
  parts.push(rest);
  return parts.join('\r\n');
}

const compactDate = (d: string) => d.replace(/-/g, '');
const compactTime = (t: string) => t.replace(':', '') + '00';
const utcStamp = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function addHour(time: string): { time: string; nextDay: boolean } {
  const [h, m] = time.split(':').map(Number);
  const total = h * 60 + m + 60;
  return { time: `${String(Math.floor(total / 60) % 24).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`, nextDay: total >= 24 * 60 };
}

/** Campi di un impegno usati dall'export (app e feed del server). Nessuna dipendenza. */
export interface IcsItem {
  id: string;
  title: string;
  description?: string;
  date: string;
  time: string | null;
  timezone: string;
  recurrence: Frequency;
  status: string;
  endDate?: string | null;
  endTime?: string | null;
  updatedAt?: Date | null;
  anchorDate?: string;
  repeatEvery?: number | null;
  repeatDays?: number[] | null;
  repeatUntil?: string | null;
  skipDates?: string[];
  /** Nome dello spazio condiviso, mostrato tra parentesi quadre nel titolo del feed */
  space?: string | null;
}

const ruleOf = (i: IcsItem) => ({
  recurrence: i.recurrence,
  repeatEvery: i.repeatEvery ?? 1,
  repeatDays: i.repeatDays ?? null,
  repeatUntil: i.repeatUntil ?? null,
  skipDates: i.skipDates ?? [],
});

export function itemToVEvent(item: IcsItem, domain = 'agendly.app', now = new Date()): string[] {
  const start = item.anchorDate && item.recurrence !== 'none' ? item.anchorDate : item.date;
  const lines = ['BEGIN:VEVENT', `UID:${item.id}@${domain}`, `DTSTAMP:${utcStamp(item.updatedAt ?? now)}`];
  if (item.time) {
    const tz = item.timezone || 'Europe/Rome';
    lines.push(`DTSTART;TZID=${tz}:${compactDate(start)}T${compactTime(item.time)}`);
    if (item.endTime) {
      lines.push(`DTEND;TZID=${tz}:${compactDate(item.endDate ?? start)}T${compactTime(item.endTime)}`);
    } else {
      const end = addHour(item.time);
      lines.push(`DTEND;TZID=${tz}:${compactDate(end.nextDay ? addDays(start, 1) : start)}T${compactTime(end.time)}`);
    }
  } else {
    lines.push(`DTSTART;VALUE=DATE:${compactDate(start)}`);
    lines.push(`DTEND;VALUE=DATE:${compactDate(addDays(item.endDate ?? start, 1))}`);
  }
  const rrule = toRRule(ruleOf(item));
  if (rrule) lines.push(`RRULE:${rrule}`);
  for (const ex of item.recurrence !== 'none' ? (item.skipDates ?? []) : []) {
    lines.push(item.time ? `EXDATE;TZID=${item.timezone || 'Europe/Rome'}:${compactDate(ex)}T${compactTime(item.time)}` : `EXDATE;VALUE=DATE:${compactDate(ex)}`);
  }
  lines.push(`SUMMARY:${escapeText(item.space ? `${item.title} [${item.space}]` : item.title)}`);
  if (item.description) lines.push(`DESCRIPTION:${escapeText(item.description)}`);
  if (item.status === 'completato') lines.push('STATUS:CONFIRMED', 'X-AGENDLY-COMPLETATO:TRUE');
  lines.push('END:VEVENT');
  return lines;
}

export function buildCalendar(items: IcsItem[], name = 'Agendly', domain?: string, extraHeaders: string[] = []): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Agendly//Agenda//IT',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeText(name)}`,
    ...extraHeaders,
    ...items.flatMap((i) => itemToVEvent(i, domain)),
    'END:VCALENDAR',
  ];
  return lines.map(foldLine).join('\r\n') + '\r\n';
}
