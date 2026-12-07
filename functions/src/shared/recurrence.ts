/**
 * Motore delle ricorrenze di Agendly, condiviso tra web app (src/lib) e Cloud Functions.
 * Nessuna dipendenza: lavora su date locali "YYYY-MM-DD" con aritmetica UTC, così il fuso
 * del dispositivo non influisce. L'orario e il fuso dell'impegno si applicano dopo.
 *
 * Regola: frequenza (giornaliera, settimanale, mensile, annuale), "ogni N", giorni della
 * settimana (solo settimanale), data di fine facoltativa e date saltate (eccezioni).
 * Le occorrenze si calcolano sempre dalla data di ancoraggio (la prima), così il 31 del mese
 * diventa il 30 o il 28 nei mesi più corti senza "slittare" nei mesi successivi.
 */

export type Frequency = 'none' | 'daily' | 'weekly' | 'monthly' | 'yearly';

export interface RecurrenceRule {
  recurrence: Frequency;
  /** Ogni N giorni/settimane/mesi/anni (default 1) */
  repeatEvery?: number | null;
  /** Solo settimanale: giorni della settimana, 1 = lunedì … 7 = domenica */
  repeatDays?: number[] | null;
  /** Ultima data possibile (inclusa) */
  repeatUntil?: string | null;
  /** Occorrenze saltate o spostate in un impegno a sé */
  skipDates?: string[] | null;
}

export type RuleLike = Frequency | RecurrenceRule;

export const asRule = (r: RuleLike): RecurrenceRule => (typeof r === 'string' ? { recurrence: r } : r);

const DAY = 86_400_000;
const toUtc = (k: string) => Date.UTC(+k.slice(0, 4), +k.slice(5, 7) - 1, +k.slice(8, 10));
const toKey = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function addDays(key: string, days: number): string {
  return toKey(toUtc(key) + days * DAY);
}

export function diffDays(a: string, b: string): number {
  return Math.round((toUtc(a) - toUtc(b)) / DAY);
}

/** 1 = lunedì … 7 = domenica */
export function weekday(key: string): number {
  const d = new Date(toUtc(key)).getUTCDay();
  return d === 0 ? 7 : d;
}

const daysInMonth = (y: number, m0: number) => new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate();

/** Somma mesi mantenendo il giorno dell'ancoraggio, limitato all'ultimo giorno del mese. */
export function addMonths(key: string, months: number): string {
  const y = +key.slice(0, 4);
  const m0 = +key.slice(5, 7) - 1 + months;
  const year = y + Math.floor(m0 / 12);
  const month = ((m0 % 12) + 12) % 12;
  const day = Math.min(+key.slice(8, 10), daysInMonth(year, month));
  return toKey(Date.UTC(year, month, day));
}

const every = (rule: RecurrenceRule) => Math.max(1, Math.min(99, Math.floor(rule.repeatEvery ?? 1)));

/**
 * Genera le occorrenze in ordine a partire dalla prima >= `from` (o dall'ancoraggio).
 * Restituisce al massimo `max` date e mai oltre `to` o `repeatUntil`.
 */
export function occurrences(anchor: string, ruleLike: RuleLike, from: string, to: string, max = 400): string[] {
  const rule = asRule(ruleLike);
  const out: string[] = [];
  const skip = new Set(rule.skipDates ?? []);
  const end = rule.repeatUntil && rule.repeatUntil < to ? rule.repeatUntil : to;
  const push = (d: string) => {
    if (d >= from && d <= end && d >= anchor && !skip.has(d)) out.push(d);
  };
  if (rule.recurrence === 'none') {
    push(anchor);
    return out;
  }
  const n = every(rule);
  const start = from > anchor ? from : anchor;

  if (rule.recurrence === 'daily') {
    let k = Math.max(0, Math.floor(diffDays(start, anchor) / n));
    for (let d = addDays(anchor, k * n); d <= end && out.length < max; k++, d = addDays(anchor, k * n)) push(d);
    return out;
  }

  if (rule.recurrence === 'weekly') {
    const days = [...new Set((rule.repeatDays ?? []).filter((x) => x >= 1 && x <= 7))].sort();
    const weekDays = days.length ? days : [weekday(anchor)];
    const monday = addDays(anchor, 1 - weekday(anchor));
    let w = Math.max(0, Math.floor(diffDays(start, monday) / (7 * n)) - 1);
    for (let guard = 0; guard < 5000 && out.length < max; guard++, w++) {
      const weekStart = addDays(monday, w * 7 * n);
      if (weekStart > end) break;
      for (const wd of weekDays) push(addDays(weekStart, wd - 1));
    }
    return out.slice(0, max);
  }

  const months = rule.recurrence === 'yearly' ? 12 * n : n;
  // Salto in avanti approssimato, poi si procede in ordine.
  const approx = Math.max(0, Math.floor(diffDays(start, anchor) / (31 * months)) - 1);
  for (let k = approx, guard = 0; guard < 5000 && out.length < max; k++, guard++) {
    const d = addMonths(anchor, k * months);
    if (d > end) break;
    push(d);
  }
  return out;
}

/** Prima occorrenza successiva a `after` (esclusa) e non prima di `min`; null se la serie è finita. */
export function nextOccurrence(anchor: string, rule: RuleLike, after: string, min = after): string | null {
  const from = addDays(after > min ? after : min, after >= min ? 1 : 0);
  return occurrences(anchor, rule, from, '9999-12-31', 1)[0] ?? null;
}

/** Prima occorrenza in data `date` o successiva; null se non ce ne sono più. */
export function occurrenceOnOrAfter(anchor: string, rule: RuleLike, date: string): string | null {
  return occurrences(anchor, rule, date, '9999-12-31', 1)[0] ?? null;
}

const WD = ['lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato', 'domenica'];

/** Descrizione in italiano, es. "Ogni 2 settimane, lun e gio, fino al 2027-06-30". */
export function describeRule(ruleLike: RuleLike, anchor: string): string {
  const rule = asRule(ruleLike);
  if (rule.recurrence === 'none') return 'Non si ripete';
  const n = every(rule);
  const unit = { daily: ['Ogni giorno', 'giorni'], weekly: ['Ogni settimana', 'settimane'], monthly: ['Ogni mese', 'mesi'], yearly: ['Ogni anno', 'anni'] }[rule.recurrence];
  let s = n === 1 ? unit[0] : `Ogni ${n} ${unit[1]}`;
  if (rule.recurrence === 'weekly') {
    const days = rule.repeatDays?.length ? [...rule.repeatDays].sort() : [weekday(anchor)];
    s += `, ${days.map((d) => WD[d - 1].slice(0, 3)).join(', ')}`;
  }
  if (rule.recurrence === 'monthly') s += `, il giorno ${+anchor.slice(8, 10)}`;
  if (rule.recurrence === 'yearly') s += `, il ${+anchor.slice(8, 10)}/${+anchor.slice(5, 7)}`;
  if (rule.repeatUntil) s += `, fino al ${+rule.repeatUntil.slice(8, 10)}/${+rule.repeatUntil.slice(5, 7)}/${rule.repeatUntil.slice(0, 4)}`;
  return s;
}

/** RRULE iCalendar equivalente (senza DTSTART), per l'esportazione .ics. */
export function toRRule(ruleLike: RuleLike): string | null {
  const rule = asRule(ruleLike);
  if (rule.recurrence === 'none') return null;
  const parts = [`FREQ=${rule.recurrence.toUpperCase()}`];
  const n = every(rule);
  if (n > 1) parts.push(`INTERVAL=${n}`);
  if (rule.recurrence === 'weekly' && rule.repeatDays?.length) {
    parts.push(`BYDAY=${[...rule.repeatDays].sort().map((d) => ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'][d - 1]).join(',')}`);
  }
  if (rule.repeatUntil) parts.push(`UNTIL=${rule.repeatUntil.replace(/-/g, '')}`);
  return parts.join(';');
}
