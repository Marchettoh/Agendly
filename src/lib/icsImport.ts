import { occurrenceOnOrAfter, occurrences, type Frequency, type RecurrenceRule } from '../../functions/src/shared/recurrence';
import { addDaysKey, isValidTimezone, toDateKey, toTimeKey, zonedToUtc } from './time';
import type { ItemInput } from './types';

/**
 * Importazione di file .ics (Google Calendar, Apple Calendario, Outlook).
 * Gli orari vengono portati nel fuso dell'utente; le ricorrenze supportate diventano serie
 * di Agendly (giornaliera, settimanale con giorni, mensile, annuale, ogni N, fine, eccezioni),
 * le altre vengono importate come singolo impegno.
 */

export interface ImportedEvent {
  /** UID dell'evento nel calendario di origine (serve a non importarlo due volte) */
  sourceUid: string;
  input: ItemInput;
  /** Inizio della serie, se diverso dalla data della prossima occorrenza */
  anchorDate: string;
  /** Date saltate della serie (EXDATE e occorrenze modificate) */
  skipDates: string[];
}

export interface ImportResult {
  events: ImportedEvent[];
  /** Eventi annullati, troppo vecchi o non leggibili */
  skipped: number;
  /** Ricorrenze troppo complesse importate come singolo impegno */
  simplified: number;
}

interface Prop {
  name: string;
  params: Record<string, string>;
  value: string;
}

export function unescapeText(s: string): string {
  return s.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');
}

function parseLine(line: string): Prop | null {
  // Il primo ":" fuori dalle virgolette separa nome/parametri dal valore.
  let inQuote = false;
  let idx = -1;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') inQuote = !inQuote;
    else if (c === ':' && !inQuote) {
      idx = i;
      break;
    }
  }
  if (idx < 0) return null;
  const [name, ...rawParams] = line.slice(0, idx).split(';');
  const params: Record<string, string> = {};
  for (const p of rawParams) {
    const eq = p.indexOf('=');
    if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, '');
  }
  return { name: name.toUpperCase(), params, value: line.slice(idx + 1) };
}

interface When {
  date: string;
  time: string | null;
}

/** Data/ora iCal nel fuso dell'utente. Fusi non IANA (es. Windows) sono trattati come ora locale. */
export function parseWhen(value: string, params: Record<string, string>, tz: string): When | null {
  const m = value.trim().match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/);
  if (!m) return null;
  const date = `${m[1]}-${m[2]}-${m[3]}`;
  if (!m[4] || params.VALUE === 'DATE') return { date, time: null };
  const time = `${m[4]}:${m[5]}`;
  let instant: Date | null = null;
  if (m[7]) instant = new Date(`${date}T${time}:${m[6] ?? '00'}Z`);
  else if (params.TZID && params.TZID !== tz && isValidTimezone(params.TZID)) instant = zonedToUtc(date, time, params.TZID);
  if (!instant) return { date, time };
  return { date: toDateKey(instant, tz), time: toTimeKey(instant, tz) };
}

const DAY_CODES: Record<string, number> = { MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6, SU: 7 };
const FREQS: Record<string, Frequency> = { DAILY: 'daily', WEEKLY: 'weekly', MONTHLY: 'monthly', YEARLY: 'yearly' };

/** RRULE → regola di Agendly; null se non rappresentabile (es. "il secondo martedì del mese"). */
export function parseRRule(value: string, tz: string): { rule: RecurrenceRule; count: number | null } | null {
  const parts: Record<string, string> = {};
  for (const kv of value.split(';')) {
    const [k, v] = kv.split('=');
    if (k && v !== undefined) parts[k.toUpperCase()] = v.toUpperCase();
  }
  const freq = FREQS[parts.FREQ];
  if (!freq) return null;
  // Regole che Agendly non sa rappresentare
  if (parts.BYSETPOS || parts.BYMONTHDAY?.includes(',') || parts.BYMONTH?.includes(',') || parts.BYHOUR || parts.BYWEEKNO || parts.BYYEARDAY) return null;
  let repeatDays: number[] | null = null;
  if (parts.BYDAY) {
    if (freq !== 'weekly' || /\d/.test(parts.BYDAY)) return null;
    repeatDays = parts.BYDAY.split(',').map((d) => DAY_CODES[d]).filter(Boolean).sort();
    if (!repeatDays.length) return null;
  }
  let repeatUntil: string | null = null;
  if (parts.UNTIL) repeatUntil = parseWhen(parts.UNTIL, {}, tz)?.date ?? null;
  const every = Math.max(1, Math.min(99, Number(parts.INTERVAL ?? 1) || 1));
  return { rule: { recurrence: freq, repeatEvery: every, repeatDays, repeatUntil, skipDates: [] }, count: parts.COUNT ? Number(parts.COUNT) || null : null };
}

function blank(): ItemInput {
  return {
    type: 'evento',
    title: '',
    description: '',
    date: '',
    time: null,
    endDate: null,
    endTime: null,
    category: 'altro',
    priority: 'media',
    status: 'da_fare',
    reminderMinutes: null,
    extraReminders: [],
    recurrence: 'none',
    repeatEvery: 1,
    repeatDays: null,
    repeatUntil: null,
  };
}

/**
 * Legge un file .ics. `today` serve a portare le serie alla prossima occorrenza;
 * gli eventi singoli finiti prima di `since` non vengono importati.
 */
export function parseIcs(text: string, tz: string, today: string, since: string, max = 1000): ImportResult {
  const lines = text.replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
  const raw: Prop[][] = [];
  let cur: Prop[] | null = null;
  let depth = 0;
  for (const l of lines) {
    if (/^BEGIN:VEVENT$/i.test(l)) {
      cur = [];
      depth = 0;
      continue;
    }
    if (/^END:VEVENT$/i.test(l)) {
      if (cur) raw.push(cur);
      cur = null;
      continue;
    }
    if (!cur) continue;
    // Salta i blocchi annidati (VALARM)
    if (/^BEGIN:/i.test(l)) depth++;
    else if (/^END:/i.test(l)) depth--;
    else if (depth === 0) {
      const p = parseLine(l);
      if (p) cur.push(p);
    }
  }

  // Occorrenze modificate (RECURRENCE-ID): diventano eventi singoli e la serie le salta.
  const overridden = new Map<string, string[]>();
  for (const props of raw) {
    const uid = props.find((p) => p.name === 'UID')?.value;
    const rid = props.find((p) => p.name === 'RECURRENCE-ID');
    if (uid && rid) {
      const w = parseWhen(rid.value, rid.params, tz);
      if (w) overridden.set(uid, [...(overridden.get(uid) ?? []), w.date]);
    }
  }

  const events: ImportedEvent[] = [];
  let skipped = 0;
  let simplified = 0;
  for (const props of raw) {
    if (events.length >= max) {
      skipped++;
      continue;
    }
    const get = (n: string) => props.find((p) => p.name === n);
    const all = (n: string) => props.filter((p) => p.name === n);
    const dtstart = get('DTSTART');
    const start = dtstart ? parseWhen(dtstart.value, dtstart.params, tz) : null;
    if (!start || get('STATUS')?.value.toUpperCase() === 'CANCELLED') {
      skipped++;
      continue;
    }
    const uid = get('UID')?.value ?? '';
    const rid = get('RECURRENCE-ID');
    const input = blank();
    input.title = unescapeText(get('SUMMARY')?.value ?? '').trim().slice(0, 140) || 'Senza titolo';
    const location = unescapeText(get('LOCATION')?.value ?? '').trim();
    input.description = [unescapeText(get('DESCRIPTION')?.value ?? '').trim(), location ? `Luogo: ${location}` : ''].filter(Boolean).join('\n\n').slice(0, 2000);
    input.date = start.date;
    input.time = start.time;

    const dtend = get('DTEND');
    const end = dtend ? parseWhen(dtend.value, dtend.params, tz) : null;
    if (end) {
      if (!start.time) {
        // Negli eventi di un giorno intero DTEND è esclusivo
        const last = addDaysKey(end.date, -1);
        input.endDate = last > start.date ? last : null;
      } else if (end.time) {
        input.endDate = end.date > start.date ? end.date : null;
        input.endTime = end.date > start.date || end.time > start.time ? end.time : null;
      }
    }

    let anchorDate = start.date;
    const rr = !rid ? get('RRULE') : undefined;
    if (rr) {
      const parsed = parseRRule(rr.value, tz);
      if (!parsed) simplified++;
      else {
        const skip = [
          ...all('EXDATE').flatMap((p) => p.value.split(',').map((v) => parseWhen(v, p.params, tz)?.date)),
          ...(overridden.get(uid) ?? []),
        ].filter((d): d is string => !!d);
        const rule: RecurrenceRule = { ...parsed.rule, skipDates: [...new Set(skip)].sort().slice(-200) };
        if (parsed.count) {
          const occ = occurrences(start.date, { ...rule, skipDates: [] }, start.date, addDaysKey(start.date, 366 * 30), parsed.count);
          rule.repeatUntil = occ[occ.length - 1] ?? start.date;
        }
        // Serie finita da tempo: non serve
        if (rule.repeatUntil && rule.repeatUntil < since) {
          skipped++;
          continue;
        }
        const span = input.endDate ? Math.round((Date.parse(input.endDate) - Date.parse(start.date)) / 86_400_000) : 0;
        const next = occurrenceOnOrAfter(start.date, rule, today < start.date ? start.date : today) ?? start.date;
        Object.assign(input, {
          recurrence: rule.recurrence,
          repeatEvery: rule.repeatEvery,
          repeatDays: rule.repeatDays,
          repeatUntil: rule.repeatUntil,
          date: next,
          endDate: span > 0 ? addDaysKey(next, span) : null,
        });
        anchorDate = start.date;
        events.push({ sourceUid: (uid || `${input.title}-${start.date}`).slice(0, 300), input, anchorDate, skipDates: rule.skipDates ?? [] });
        continue;
      }
    }
    if ((input.endDate ?? input.date) < since) {
      skipped++;
      continue;
    }
    const sourceUid = (rid ? `${uid}#${start.date}` : uid || `${input.title}-${start.date}`).slice(0, 300);
    events.push({ sourceUid, input, anchorDate, skipDates: [] });
  }
  return { events, skipped, simplified };
}
