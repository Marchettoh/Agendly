/**
 * Presenze al lavoro: entrate, uscite e ore fatte.
 *
 *  - users/{uid}/ore/impostazioni   ore previste e famiglia con cui sono condivise
 *  - users/{uid}/timbrature/aperta  il turno in corso (esiste solo tra entrata e uscita)
 *  - users/{uid}/timbrature/{id}    i turni conclusi
 *
 * Le ore restano sotto l'utente (si eliminano con l'account) e, se lui lo sceglie, i familiari di
 * UNA sua agenda di Casa le vedono e possono timbrare al posto suo. Il turno in corso ha un id fisso:
 * se due persone premono "Entrata" o "Uscita" insieme, le regole accettano solo la prima.
 */
import {
  collection,
  deleteDoc,
  doc,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type DocumentData,
} from 'firebase/firestore';
import { getFirebase } from './firebase';
import { addDaysKey, toDateKey, zonedToUtc } from './time';

export const OPEN_ID = 'aperta';
const MINUTE = 60_000;
/** Oltre queste ore un turno aperto è quasi certamente un'uscita dimenticata: non viene conteggiato. */
export const FORGOTTEN_HOURS = 14;
/** Scarto entro cui la giornata vale come completa. */
export const TOLERANCE_MINUTES = 5;

export interface OreSettings {
  enabled: boolean;
  /** Agenda di Casa i cui familiari vedono e timbrano, null = solo l'utente */
  agendaId: string | null;
  dayMinutes: number;
  monthMinutes: number;
  timezone: string;
}

export const DEFAULT_ORE = { dayMinutes: 8 * 60, monthMinutes: 160 * 60 };

export interface Turno {
  id: string;
  /** Giorno dell'entrata: un turno che passa la mezzanotte conta nel giorno in cui è iniziato */
  date: string;
  start: Date;
  end: Date | null;
  startBy: string;
  startByName: string;
  endBy: string | null;
  endByName: string | null;
}

export interface Author {
  uid: string;
  name: string;
}

const settingsRef = (uid: string) => doc(getFirebase().db, 'users', uid, 'ore', 'impostazioni');
const turniCol = (uid: string) => collection(getFirebase().db, 'users', uid, 'timbrature');

/** Vedi items.ts: offline non si attende la conferma del server. */
async function commit(write: Promise<void>): Promise<void> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    write.catch((e) => console.error('Sincronizzazione fallita', e));
    return;
  }
  await write;
}

/** Le regole rifiutano la seconda timbratura: lo diciamo in chiaro invece di "non hai i permessi". */
async function commitPunch(write: Promise<void>, already: string): Promise<void> {
  try {
    await commit(write);
  } catch (e) {
    if ((e as { code?: string }).code === 'permission-denied') throw new Error(already);
    throw e;
  }
}

export function subscribeOre(uid: string, onData: (s: OreSettings | null) => void, onError: (e: Error) => void) {
  return onSnapshot(
    settingsRef(uid),
    (snap) => {
      const d = snap.data();
      onData(
        d
          ? { enabled: d.enabled === true, agendaId: d.agendaId ?? null, dayMinutes: d.dayMinutes, monthMinutes: d.monthMinutes, timezone: d.timezone }
          : null,
      );
    },
    onError,
  );
}

export async function saveOre(uid: string, s: OreSettings) {
  await commit(setDoc(settingsRef(uid), { ...s, updatedAt: serverTimestamp() }));
}

function toTurno(id: string, d: DocumentData): Turno {
  return {
    id,
    date: d.date,
    start: d.start.toDate(),
    end: d.end?.toDate() ?? null,
    startBy: d.startBy,
    startByName: d.startByName ?? '',
    endBy: d.endBy ?? null,
    endByName: d.endByName ?? null,
  };
}

/** Turni conclusi con entrata nel mese (YYYY-MM), dal più recente. */
export function subscribeMonth(uid: string, month: string, onData: (t: Turno[]) => void, onError: (e: Error) => void) {
  return onSnapshot(
    query(turniCol(uid), where('date', '>=', `${month}-01`), where('date', '<=', `${month}-31`)),
    (snap) =>
      onData(
        snap.docs
          .filter((d) => d.id !== OPEN_ID)
          .map((d) => toTurno(d.id, d.data()))
          .sort((a, b) => b.start.getTime() - a.start.getTime()),
      ),
    onError,
  );
}

export function subscribeOpen(uid: string, onData: (t: Turno | null) => void, onError: (e: Error) => void) {
  return onSnapshot(doc(turniCol(uid), OPEN_ID), (snap) => onData(snap.exists() ? toTurno(snap.id, snap.data()) : null), onError);
}

const floorMinute = (d: Date) => new Date(Math.floor(d.getTime() / MINUTE) * MINUTE);
const sign = (a: Author) => ({ updatedBy: a.uid, updatedAt: serverTimestamp() });

export async function clockIn(uid: string, tz: string, author: Author, at = new Date()) {
  const start = floorMinute(at);
  await commitPunch(
    setDoc(doc(turniCol(uid), OPEN_ID), {
      date: toDateKey(start, tz),
      start: Timestamp.fromDate(start),
      end: null,
      startBy: author.uid,
      startByName: author.name.slice(0, 80),
      endBy: null,
      endByName: null,
      createdAt: serverTimestamp(),
      ...sign(author),
    }),
    'L’entrata è già stata segnata.',
  );
}

/** Chiude il turno in corso; con `start` corregge anche l'entrata. */
export async function clockOut(uid: string, open: Turno, tz: string, author: Author, at = new Date(), start = open.start) {
  const end = new Date(Math.max(floorMinute(at).getTime(), start.getTime() + MINUTE));
  const batch = writeBatch(getFirebase().db);
  batch.set(doc(turniCol(uid)), {
    date: toDateKey(start, tz),
    start: Timestamp.fromDate(start),
    end: Timestamp.fromDate(end),
    startBy: open.startBy,
    startByName: open.startByName,
    endBy: author.uid,
    endByName: author.name.slice(0, 80),
    createdAt: serverTimestamp(),
    ...sign(author),
  });
  batch.delete(doc(turniCol(uid), OPEN_ID));
  await commitPunch(batch.commit(), 'L’uscita è già stata segnata.');
}

export async function addTurno(uid: string, tz: string, author: Author, start: Date, end: Date) {
  const name = author.name.slice(0, 80);
  await commit(
    setDoc(doc(turniCol(uid)), {
      date: toDateKey(start, tz),
      start: Timestamp.fromDate(start),
      end: Timestamp.fromDate(end),
      startBy: author.uid,
      startByName: name,
      endBy: author.uid,
      endByName: name,
      createdAt: serverTimestamp(),
      ...sign(author),
    }),
  );
}

/** Corregge gli orari di un turno (per quello in corso solo l'entrata). */
export async function updateTurno(uid: string, id: string, tz: string, author: Author, start: Date, end: Date | null) {
  await commit(
    updateDoc(doc(turniCol(uid), id), { date: toDateKey(start, tz), start: Timestamp.fromDate(start), end: end && Timestamp.fromDate(end), ...sign(author) }),
  );
}

export async function deleteTurno(uid: string, id: string) {
  await commit(deleteDoc(doc(turniCol(uid), id)));
}

// ---- Calcoli ----

export const isForgotten = (t: Turno, now: Date) => !t.end && now.getTime() - t.start.getTime() > FORGOTTEN_HOURS * 60 * MINUTE;

/** Minuti lavorati: un turno in corso conta fino ad adesso, un'uscita dimenticata zero finché non si corregge. */
export function turnoMinutes(t: Turno, now: Date): number {
  if (!t.end && isForgotten(t, now)) return 0;
  return Math.max(0, Math.floor(((t.end ?? now).getTime() - t.start.getTime()) / MINUTE));
}

export interface DaySummary {
  date: string;
  turni: Turno[];
  minutes: number;
  /** Minuti in più o in meno rispetto alla giornata prevista */
  delta: number;
  /** Giornata ancora in corso: lo scarto non è definitivo */
  running: boolean;
  ok: boolean;
}

export interface MonthSummary {
  days: DaySummary[];
  minutes: number;
  /** Minuti che mancano all'obiettivo del mese (0 se raggiunto) */
  missing: number;
  /** Giorni conclusi e quanti di questi hanno raggiunto le ore previste */
  closedDays: number;
  okDays: number;
  /** Somma degli scarti dei giorni conclusi */
  balance: number;
}

export function monthSummary(turni: Turno[], s: Pick<OreSettings, 'dayMinutes' | 'monthMinutes'>, today: string, now: Date): MonthSummary {
  const byDate = new Map<string, Turno[]>();
  for (const t of turni) byDate.set(t.date, [...(byDate.get(t.date) ?? []), t]);
  const days = [...byDate]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([date, list]): DaySummary => {
      const minutes = list.reduce((n, t) => n + turnoMinutes(t, now), 0);
      const delta = minutes - s.dayMinutes;
      const ok = delta >= -TOLERANCE_MINUTES;
      return {
        date,
        turni: [...list].sort((a, b) => a.start.getTime() - b.start.getTime()),
        minutes,
        delta,
        running: list.some((t) => !t.end) || (date >= today && !ok),
        ok,
      };
    });
  const minutes = days.reduce((n, d) => n + d.minutes, 0);
  const closed = days.filter((d) => !d.running);
  return {
    days,
    minutes,
    missing: Math.max(0, s.monthMinutes - minutes),
    closedDays: closed.length,
    okDays: closed.filter((d) => d.ok).length,
    balance: closed.reduce((n, d) => n + d.delta, 0),
  };
}

/** "7h 45m", "8h", "20m" */
export function formatMinutes(minutes: number): string {
  const abs = Math.abs(Math.round(minutes));
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  if (!h) return `${m}m`;
  return m ? `${h}h ${String(m).padStart(2, '0')}m` : `${h}h`;
}

/** "+30m", "−1h 15m", "in pari" */
export function formatDelta(minutes: number): string {
  if (!minutes) return 'in pari';
  return `${minutes > 0 ? '+' : '−'}${formatMinutes(minutes)}`;
}

/** Orari scritti a mano: se l'uscita è prima dell'entrata, il turno finisce il giorno dopo. */
export function parseTurno(date: string, from: string, to: string, tz: string): { start: Date; end: Date } {
  return { start: zonedToUtc(date, from, tz), end: zonedToUtc(to <= from ? addDaysKey(date, 1) : date, to, tz) };
}

/** Perché gli orari non vanno bene, null se sono validi. */
export function turnoProblem(start: Date, end: Date | null, others: Turno[], now: Date): string | null {
  if (start > now) return 'L’entrata non può essere nel futuro.';
  if (end && end > now) return 'L’uscita non può essere nel futuro.';
  if (end && end.getTime() - start.getTime() >= 24 * 60 * MINUTE) return 'Entrata e uscita non possono coincidere.';
  const until = end ?? now;
  if (others.some((o) => start < (o.end ?? now) && o.start < until)) return 'Questi orari si sovrappongono a un altro turno.';
  return null;
}
