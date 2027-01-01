import { addDaysKey, diffDaysKey } from './time';
import type { ItemInput } from './types';

/**
 * Importazione dei turni da un foglio orari settimanale (Excel o screenshot letto con OCR).
 * Il foglio ha una riga d'intestazione con i giorni ("LUN 14", "MART 15", "DOM 03 GENNAIO")
 * e sotto, nella colonna di ogni giorno, celle come "MARCO 18:00-21:00" o "MARCO 21.00-22:00 RHIO".
 * Si tengono solo le celle col nome cercato; il luogo scritto nella cella vince sul predefinito.
 */

export type Cell = string | number | boolean | Date | null | undefined;

export interface FoundShift {
  /** Chiave stabile per non importare due volte lo stesso turno */
  id: string;
  date: string;
  start: string;
  end: string;
  /** Luogo scritto nella cella (null = usa quello scelto nell'app) */
  place: string | null;
  /** "DA RHIO": parte del turno nel luogo scelto, poi si va a finirlo lì → "Gastronomia + Rhio" */
  joins?: boolean;
  /** Testo originale della cella */
  raw: string;
}

export interface GridResult {
  shifts: FoundShift[];
  /** Giorni trovati nelle intestazioni (anche quelli senza turni) */
  days: string[];
}

const WEEKDAYS: Record<string, number> = { LUN: 1, MAR: 2, MER: 3, GIO: 4, VEN: 5, SAB: 6, DOM: 7 };
const MONTHS = ['GEN', 'FEB', 'MAR', 'APR', 'MAG', 'GIU', 'LUG', 'AGO', 'SET', 'OTT', 'NOV', 'DIC'];
const WEEKDAY_WORD = '(LUN|MAR|MER|GIO|VEN|SAB|DOM)(?:EDI|EDÌ|TEDI|TEDÌ|T|COLEDI|COLEDÌ|C|VEDI|VEDÌ|V|ERDI|ERDÌ|ATO|ENICA)?\\.?';
const HEADER_RE = new RegExp(`${WEEKDAY_WORD}\\s*(\\d{1,2})(?![\\d:.,])(?:\\s+(GEN|FEB|MAR|APR|MAG|GIU|LUG|AGO|SET|OTT|NOV|DIC)[A-Z]*)?`);
const WEEKDAY_TOKEN_RE = new RegExp(`${WEEKDAY_WORD}$`);
const WEEKDAY_ONLY_RE = new RegExp(`^${WEEKDAY_WORD}$`);
const WEEKDAY_CODES = ['LUN', 'MAR', 'MER', 'GIO', 'VEN', 'SAB', 'DOM'];
const TIME_RANGE_RE = /(\d{1,2})(?:[:.,](\d{2}))?\s*[-–—]\s*(\d{1,2})(?:[:.,](\d{2}))?/g;
/** Parole che possono stare tra il nome e l'orario senza essere il nome di un collega */
const FILLER = new Set(['DA', 'DAL', 'DALLE', 'ALLE', 'A', 'AL', 'E', 'IN', 'ORE', 'H', 'DALLA', 'PER', 'POI', 'ANCHE']);

const upper = (s: string) => s.toUpperCase().replace(/\s+/g, ' ').trim();
const letters = (s: string) => s.toUpperCase().replace(/[^A-ZÀ-Ý]/g, '');

function isoWeekday(dateKey: string): number {
  const d = new Date(`${dateKey}T12:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
}

function utcDateKey(d: Date): string {
  return d.toISOString().slice(0, 10);
}

interface HeaderInfo {
  weekday: number | null;
  day: number | null;
  month: number | null;
  date?: string;
}

/** Riconosce un'intestazione di giorno: "LUN 14", "MERC 30", "VEN 01 GENNAIO" o una data vera di Excel. */
export function headerInfo(cell: Cell): HeaderInfo | null {
  if (cell instanceof Date && !isNaN(cell.getTime())) {
    const date = utcDateKey(cell);
    return { weekday: isoWeekday(date), day: Number(date.slice(8)), month: Number(date.slice(5, 7)), date };
  }
  if (typeof cell === 'number' && Number.isInteger(cell) && cell > 40000 && cell < 60000) {
    // Data di Excel non riconosciuta come tale (numero di serie)
    const date = addDaysKey('1899-12-30', cell);
    return { weekday: isoWeekday(date), day: Number(date.slice(8)), month: Number(date.slice(5, 7)), date };
  }
  if (typeof cell !== 'string') return null;
  const m = upper(cell).match(HEADER_RE);
  if (!m) {
    // Solo il giorno della settimana ("VEN"): la data si ricava dagli altri giorni
    const w = upper(cell).match(WEEKDAY_ONLY_RE);
    return w ? { weekday: WEEKDAYS[w[1]], day: null, month: null } : null;
  }
  const day = Number(m[2]);
  if (day < 1 || day > 31) return null;
  return { weekday: WEEKDAYS[m[1]], day, month: m[3] ? MONTHS.indexOf(m[3]) + 1 : null };
}

/**
 * Data più vicina a `ref` con quel giorno del mese e della settimana (e mese, se scritto).
 * Serve perché nei fogli l'anno (e spesso il mese) non c'è.
 */
export function resolveDay(info: HeaderInfo, ref: string, maxDays = 200): string | null {
  if (info.date) return info.date;
  if (info.day == null) return null;
  for (let k = 0; k <= maxDays; k++) {
    for (const off of k === 0 ? [0] : [k, -k]) {
      const d = addDaysKey(ref, off);
      if (Number(d.slice(8)) !== info.day) continue;
      if (info.weekday && isoWeekday(d) !== info.weekday) continue;
      if (info.month && Number(d.slice(5, 7)) !== info.month) continue;
      return d;
    }
  }
  return null;
}

/** Luogo del turno: quello della cella, unito al predefinito se la cella dice "DA <luogo>". */
export function shiftPlace(s: Pick<FoundShift, 'place' | 'joins'>, fallback: string): string {
  if (!s.place) return fallback;
  return s.joins && s.place !== fallback ? `${fallback} + ${s.place}` : s.place;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Nomi dei luoghi trovati in una parola: "GASTR", "GASTRe" → Gastronomia; "RHIO" → Rhio. */
export function matchPlace(word: string, places: string[]): string | null {
  const w = letters(word);
  if (w.length < 4) return null;
  for (const p of places) {
    const pl = letters(p);
    if (pl.length >= 4 ? w.slice(0, 4) === pl.slice(0, 4) : w === pl) return p;
  }
  return null;
}

function isName(word: string, name: string): boolean {
  const w = letters(word);
  // Lo screenshot può aggiungere un carattere spurio davanti al nome ("[MARCO", "JMARCO")
  return w === name || (w.endsWith(name) && w.length <= name.length + 2);
}

/** Turni del nome cercato dentro il testo di una cella. */
export function shiftsInCell(text: string, nameRaw: string, places: string[]): { start: string; end: string; place: string | null; joins?: boolean }[] {
  const name = letters(nameRaw);
  if (!name) return [];
  const words = upper(text).split(' ').filter(Boolean);
  const out: { start: string; end: string; place: string | null; joins?: boolean }[] = [];
  for (let i = 0; i < words.length; i++) {
    if (!isName(words[i], name)) continue;
    // Il segmento finisce al prossimo nome (anche il proprio) dopo aver visto un orario
    const seg: string[] = [];
    let sawTime = false;
    for (let j = i + 1; j < words.length; j++) {
      const w = words[j];
      const l = letters(w);
      if (isName(w, name)) break;
      if (sawTime && l.length >= 3 && l === w.replace(/[^A-ZÀ-Ý]/g, '') && !FILLER.has(l) && !matchPlace(w, places)) break;
      if (/\d/.test(w)) sawTime = true;
      seg.push(w);
    }
    const s = seg.join(' ');
    const ranges: { start: string; end: string; from: number; to: number }[] = [];
    for (const m of s.matchAll(TIME_RANGE_RE)) {
      const h1 = Number(m[1]);
      const m1 = Number(m[2] ?? 0);
      const h2 = Number(m[3]);
      const m2 = Number(m[4] ?? 0);
      if (h1 > 24 || h2 > 24 || m1 > 59 || m2 > 59) continue;
      // "18-21" senza minuti va bene, ma "3-4" isolati potrebbero essere altro: servono ore sensate
      if (!m[2] && !m[4] && (h1 < 5 || h2 < 5)) continue;
      ranges.push({ start: `${pad(h1 % 24)}:${pad(m1)}`, end: `${pad(h2 % 24)}:${pad(m2)}`, from: m.index ?? 0, to: (m.index ?? 0) + m[0].length });
    }
    const placeHits: { place: string; at: number; joins: boolean }[] = [];
    let pos = 0;
    for (const [k, w] of seg.entries()) {
      const p = matchPlace(w, places);
      if (p) placeHits.push({ place: p, at: pos, joins: letters(seg[k - 1] ?? '') === 'DA' });
      pos += w.length + 1;
    }
    ranges.forEach((r, k) => {
      const nextFrom = ranges[k + 1]?.from ?? Infinity;
      const after = placeHits.find((h) => h.at >= r.to && h.at < nextFrom);
      const before = [...placeHits].reverse().find((h) => h.at < r.from && h.at >= (ranges[k - 1]?.to ?? -1));
      const hit = after ?? before;
      out.push({ start: r.start, end: r.end, place: hit?.place ?? null, ...(hit?.joins ? { joins: true } : {}) });
    });
    i += seg.length;
  }
  return out;
}

const cellText = (c: Cell) => (c == null ? '' : c instanceof Date ? '' : String(c));

/**
 * Legge una griglia (righe × colonne) e restituisce i turni di `name`.
 * Una riga con almeno 3 giorni è un'intestazione: le righe sotto, fino alla prossima intestazione,
 * appartengono a quei giorni colonna per colonna.
 */
export function parseGrid(rows: Cell[][], name: string, places: string[], today: string): GridResult {
  const shifts: FoundShift[] = [];
  const days = new Set<string>();
  let columns = new Map<number, string>();
  for (const row of rows) {
    const heads = row.map((c, idx) => ({ idx, info: headerInfo(c) })).filter((h): h is { idx: number; info: HeaderInfo } => !!h.info);
    if (heads.length >= 3) {
      columns = new Map();
      // Il primo giorno con data leggibile fa da riferimento per gli altri della stessa settimana
      let anchor: { date: string; weekday: number } | null = null;
      for (const h of heads) {
        const date = resolveDay(h.info, anchor?.date ?? today);
        if (date && !anchor) anchor = { date, weekday: isoWeekday(date) };
      }
      if (!anchor) continue;
      for (const h of heads) {
        let date = resolveDay(h.info, anchor.date);
        // Giorno illeggibile o incoerente: lo ricavo dal giorno della settimana
        if (h.info.weekday && (!date || Math.abs(diffDaysKey(date, anchor.date)) > 7)) date = addDaysKey(anchor.date, h.info.weekday - anchor.weekday);
        if (!date) continue;
        columns.set(h.idx, date);
        days.add(date);
      }
      continue;
    }
    for (const [idx, date] of columns) {
      const raw = cellText(row[idx]).trim();
      if (!raw) continue;
      for (const s of shiftsInCell(raw, name, places)) {
        const id = `turno:${letters(name)}:${date}:${s.start}-${s.end}`;
        if (!shifts.some((x) => x.id === id)) shifts.push({ id, date, start: s.start, end: s.end, place: s.place, ...(s.joins ? { joins: true } : {}), raw });
      }
    }
  }
  shifts.sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
  return { shifts, days: [...days].sort() };
}

export interface OcrWord {
  text: string;
  x0: number;
  x1: number;
}

/**
 * Trasforma le righe lette dall'OCR in una griglia: le colonne sono date dalla posizione
 * dei giorni nell'intestazione, e ogni parola va nella colonna in cui cade.
 */
export function gridFromOcr(lines: OcrWord[][]): Cell[][] {
  const rows: Cell[][] = [];
  let starts: number[] = [];
  let gap = 0;
  for (const words of lines) {
    // Intestazione: parole-giorno seguite da un numero
    const heads: { at: number; x0: number }[] = [];
    words.forEach((w, k) => {
      if (WEEKDAY_TOKEN_RE.test(upper(w.text)) && /^\d{1,2}\b/.test(words[k + 1]?.text ?? '')) heads.push({ at: k, x0: w.x0 });
    });
    if (heads.length >= 3) {
      const cols = heads.map((h, k) => {
        const end = heads[k + 1]?.at ?? words.length;
        // Tolgo eventuali caratteri spuri davanti al giorno ("6JLUN")
        const text = words.slice(h.at, end).map((w) => w.text).join(' ').replace(/^.*?(?=LUN|MAR|MER|GIO|VEN|SAB|DOM)/i, '');
        return { x: h.x0, text, weekday: WEEKDAYS[upper(text).slice(0, 3)] ?? 0 };
      });
      const steps = cols.slice(1).map((c, k) => ({ dx: c.x - cols[k].x, dw: c.weekday - cols[k].weekday })).filter((st) => st.dw > 0);
      const unit = steps.map((st) => st.dx / st.dw).sort((a, b) => a - b);
      gap = unit[Math.floor(unit.length / 2)] ?? 0;
      // Giorni che l'OCR non ha letto ("EN18" al posto di "VEN 18"): colonne ricavate dalla posizione
      const full: { x: number; text: string }[] = [];
      cols.forEach((c, k) => {
        if (k === 0 && c.weekday > 1 && gap) for (let w = 1; w < c.weekday; w++) if (c.x - (c.weekday - w) * gap > -gap * 0.2) full.push({ x: c.x - (c.weekday - w) * gap, text: WEEKDAY_CODES[w - 1] });
        full.push({ x: c.x, text: c.text });
        const next = cols[k + 1];
        if (next && c.weekday && next.weekday - c.weekday > 1) {
          const n = next.weekday - c.weekday;
          for (let w = 1; w < n; w++) full.push({ x: c.x + ((next.x - c.x) * w) / n, text: WEEKDAY_CODES[c.weekday + w - 1] });
        }
        if (!next && c.weekday && gap) for (let w = c.weekday + 1; w <= 7; w++) full.push({ x: c.x + (w - c.weekday) * gap, text: WEEKDAY_CODES[w - 1] });
      });
      starts = full.map((c) => c.x);
      rows.push(full.map((c) => c.text));
      continue;
    }
    if (!starts.length) continue;
    const margin = gap * 0.12;
    const row: Cell[] = [];
    for (const w of words) {
      let col = -1;
      for (let k = 0; k < starts.length; k++) if (w.x0 >= starts[k] - margin) col = k;
      // Oltre l'ultima colonna conosciuta (giorno tagliato nello screenshot): la parola si ignora
      if (col < 0 || (col === starts.length - 1 && w.x0 > starts[col] + gap * 1.05)) continue;
      row[col] = row[col] ? `${row[col]} ${w.text}` : w.text;
    }
    rows.push(row);
  }
  return rows;
}

export interface ShiftOptions {
  place: string;
  reminderMinutes: number | null;
}

/** Impegno di Agendly per un turno. */
export function shiftToInput(s: FoundShift, place: string, reminderMinutes: number | null): ItemInput {
  const overnight = s.end <= s.start;
  return {
    type: 'evento',
    title: `Turno ${place}`.trim(),
    description: `Dal foglio orari: ${s.raw}`.slice(0, 2000),
    date: s.date,
    time: s.start,
    endDate: overnight ? addDaysKey(s.date, 1) : null,
    endTime: s.end,
    category: 'lavoro',
    priority: 'media',
    status: 'da_fare',
    reminderMinutes,
    extraReminders: [],
    recurrence: 'none',
    repeatEvery: 1,
    repeatDays: null,
    repeatUntil: null,
  };
}
