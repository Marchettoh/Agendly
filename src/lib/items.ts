import {
  collection,
  deleteDoc,
  getDocs,
  type Query,
  where,
  doc,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  type DocumentData,
  type QueryDocumentSnapshot,
  type DocumentSnapshot,
} from 'firebase/firestore';
import { getFirebase } from './firebase';
import { DEFAULT_REMINDER_TIME, addDaysKey, diffDaysKey, nextRecurringDate, todayKey, zonedToUtc } from './time';
import { occurrenceOnOrAfter, occurrences } from '../../functions/src/shared/recurrence';
import { ruleOf } from './rule';
import type { Item, ItemDoc, ItemInput, Recurrence, Status, WorkVisibility } from './types';

/** Campi degli impegni negli spazi Lavoro: a chi è assegnato e chi lo vede. */
export interface WorkFields {
  assignees: string[];
  visibility: WorkVisibility;
}

const itemsCol = (uid: string, agendaId: string | null = null) =>
  agendaId ? collection(getFirebase().db, 'agendas', agendaId, 'items') : collection(getFirebase().db, 'users', uid, 'items');
const itemRef = (uid: string, item: Pick<Item, 'id' | 'agendaId'>) => doc(itemsCol(uid, item.agendaId), item.id);

/** Sposta la voce a una nuova data mantenendo la durata degli impegni su più giorni. */
function withDate(input: ItemInput, date: string): ItemInput {
  const endDate = input.endDate ? addDaysKey(date, Math.max(0, diffDaysKey(input.endDate, input.date))) : null;
  return { ...input, date, endDate };
}

/**
 * endDate viene salvata solo se diversa dalla data di inizio. I campi della ricorrenza vengono
 * ripuliti (giorni solo per il settimanale, "ogni N" tra 1 e 99, data di fine non prima dell'inizio)
 * e i promemoria aggiuntivi deduplicati (massimo 4).
 */
function normalizeEnd(input: ItemInput): ItemInput {
  let endDate = input.endDate ?? null;
  if (endDate && endDate <= input.date) endDate = null;
  const repeating = input.recurrence !== 'none';
  const days = input.recurrence === 'weekly' ? [...new Set((input.repeatDays ?? []).filter((d) => d >= 1 && d <= 7))].sort() : [];
  const until = repeating && input.repeatUntil && input.repeatUntil >= input.date ? input.repeatUntil : null;
  const extra = [...new Set((input.extraReminders ?? []).filter((m) => Number.isInteger(m) && m > 0 && m !== input.reminderMinutes))].slice(0, 4);
  return {
    ...input,
    endDate,
    endTime: input.endTime ?? null,
    repeatEvery: repeating ? Math.max(1, Math.min(99, Math.floor(input.repeatEvery ?? 1))) : 1,
    repeatDays: days.length ? days : null,
    repeatUntil: until,
    extraReminders: input.reminderMinutes === null ? [] : extra,
  };
}

/** La data della voce deve essere un'occorrenza valida della serie (es. un giorno scelto della settimana). */
function snapToSeries(input: ItemInput, anchorDate: string, skipDates: string[]): ItemInput {
  if (input.recurrence === 'none') return input;
  const first = occurrenceOnOrAfter(anchorDate, ruleOf({ ...input, skipDates }), input.date);
  return first && first !== input.date ? withDate(input, first) : input;
}

const ruleChanged = (a: ItemInput, b: Item) =>
  a.recurrence !== b.recurrence ||
  (a.repeatEvery ?? 1) !== (b.repeatEvery ?? 1) ||
  (a.repeatDays ?? []).join() !== (b.repeatDays ?? []).join() ||
  (a.repeatUntil ?? null) !== (b.repeatUntil ?? null);

/** Nome di chi sta usando l'app, firmato sulle modifiche degli impegni condivisi. */
let editorName = '';
export function setEditorName(name: string) {
  editorName = name.trim().slice(0, 80);
}

export type EditKind = 'modifica' | 'stato' | 'eliminato' | 'saltato';

/**
 * Firma dell'ultima modifica sugli impegni delle agende condivise: la Cloud Function la usa
 * per avvisare gli altri membri (solo modifiche vere, non i cambi di stato).
 */
function lastEdit(uid: string, item: Pick<Item, 'agendaId'>, kind: EditKind, extra: { fields?: string[]; date?: string } = {}) {
  if (!item.agendaId) return {};
  return { lastEdit: { by: uid, name: editorName || 'Un membro', kind, ...extra, at: serverTimestamp() } };
}

/** Cosa cambia tra la voce salvata e i nuovi valori, con le parole usate negli avvisi. */
export function changedFields(input: ItemInput, item: Item, work?: WorkFields): string[] {
  const out: string[] = [];
  if (input.title.trim() !== item.title) out.push('titolo');
  if (input.description.trim() !== (item.description ?? '')) out.push('descrizione');
  if (input.date !== item.date || (input.endDate ?? null) !== (item.endDate ?? null)) out.push('data');
  if ((input.time ?? null) !== (item.time ?? null) || (input.endTime ?? null) !== (item.endTime ?? null)) out.push('orario');
  if (ruleChanged(input, item)) out.push('ripetizione');
  if (work && ([...work.assignees].sort().join() !== [...(item.assignees ?? [])].sort().join() || work.visibility !== item.visibility)) out.push('assegnatari');
  return out;
}

/**
 * Le scritture Firestore vengono applicate subito alla cache locale, ma la Promise
 * si risolve solo alla conferma del server. Offline non attendiamo, così l'interfaccia
 * resta reattiva e la sincronizzazione avviene al ritorno della rete.
 */
async function commit(write: Promise<void>): Promise<void> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    write.catch((e) => console.error('Sincronizzazione fallita', e));
    return;
  }
  await write;
}

export function reminderInstant(date: string, time: string | null, tz: string, minutes: number): Date {
  return new Date(zonedToUtc(date, time ?? DEFAULT_REMINDER_TIME, tz).getTime() - minutes * 60_000);
}

/** Anticipi dei promemoria di una voce (principale + aggiuntivi), senza duplicati, dal più lontano. */
export function reminderOffsets(fields: { reminderMinutes: number | null; extraReminders?: number[] | null }): number[] {
  const all = [fields.reminderMinutes, ...(fields.extraReminders ?? [])].filter((m): m is number => typeof m === 'number' && m > 0);
  return [...new Set(all)].sort((a, b) => b - a);
}

/**
 * Prossimo promemoria futuro: istante e anticipo a cui si riferisce. Considera tutti gli anticipi
 * e le ricorrenze (ogni N, giorni della settimana, data di fine, date saltate).
 */
export function nextReminderAt(
  fields: {
    date: string;
    anchorDate?: string;
    time: string | null;
    timezone: string;
    reminderMinutes: number | null;
    extraReminders?: number[] | null;
    recurrence: Recurrence;
    repeatEvery?: number | null;
    repeatDays?: number[] | null;
    repeatUntil?: string | null;
    skipDates?: string[];
    status: Status;
  },
  now = new Date(),
): { at: Date; offset: number } | null {
  const offsets = reminderOffsets(fields);
  if (!offsets.length || fields.status === 'completato') return null;
  const rule = ruleOf(fields);
  const dates = rule.recurrence === 'none' ? [fields.date] : occurrences(fields.anchorDate ?? fields.date, rule, fields.date, '9999-12-31', 400);
  let best: { at: Date; offset: number } | null = null;
  for (const date of dates) {
    const start = reminderInstant(date, fields.time, fields.timezone, 0).getTime();
    if (best && start - offsets[0] * 60_000 > best.at.getTime()) break;
    for (const offset of offsets) {
      const at = start - offset * 60_000;
      if (at > now.getTime() && (!best || at < best.at.getTime())) best = { at: new Date(at), offset };
    }
  }
  return best;
}

/** Prossimo istante futuro in cui inviare il promemoria (considera ricorrenze e più anticipi). */
export function computeRemindAt(fields: Parameters<typeof nextReminderAt>[0], now = new Date()): Date | null {
  return nextReminderAt(fields, now)?.at ?? null;
}

function derived(input: ItemInput, timezone: string, anchorDate: string, skipDates: string[] = []) {
  const startAt = zonedToUtc(input.date, input.time, timezone);
  const next = nextReminderAt({ ...input, anchorDate, timezone, skipDates });
  const remindAt = next?.at ?? null;
  const hasEnd = !!(input.endDate || input.endTime);
  const endAt = hasEnd ? zonedToUtc(input.endDate ?? input.date, input.endTime ?? '23:59', timezone) : null;
  return {
    startAt: Timestamp.fromDate(startAt),
    endAt: endAt ? Timestamp.fromDate(endAt) : null,
    remindAt: remindAt ? Timestamp.fromDate(remindAt) : null,
    remindOffset: next?.offset ?? null,
  };
}

export function fromSnapshot(snap: QueryDocumentSnapshot<DocumentData> | DocumentSnapshot<DocumentData>): Item | null {
  const d = snap.data({ serverTimestamps: 'estimate' }) as ItemDoc | undefined;
  if (!d) return null;
  return {
    ...d,
    id: snap.id,
    agendaId: snap.ref.parent.parent?.parent.id === 'agendas' ? snap.ref.parent.parent.id : null,
    description: d.description ?? '',
    endDate: d.endDate ?? null,
    endTime: d.endTime ?? null,
    startAt: d.startAt.toDate(),
    endAt: d.endAt ? d.endAt.toDate() : null,
    remindAt: d.remindAt ? d.remindAt.toDate() : null,
    completedAt: d.completedAt ? d.completedAt.toDate() : null,
    createdAt: d.createdAt ? d.createdAt.toDate() : null,
    updatedAt: d.updatedAt ? d.updatedAt.toDate() : null,
  };
}

type Unsub = () => void;
const REPEATING = ['daily', 'weekly', 'monthly', 'yearly'];

/**
 * Ascolta solo gli impegni recenti: quelli dal `cutoff` in poi più tutte le serie ricorrenti.
 * Lo storico più vecchio non viene scaricato a ogni avvio (si cerca a richiesta con fetchOlderItems).
 * Ogni query di base diventa due listener (data recente / ricorrente); i risultati vengono uniti.
 */
function subscribeWindowed(bases: Query<DocumentData>[], cutoff: string | null, onData: (items: Item[]) => void, onError: (e: Error) => void): Unsub {
  const queries = cutoff
    ? bases.flatMap((b) => [query(b, where('date', '>=', cutoff)), query(b, where('recurrence', 'in', REPEATING))])
    : bases;
  const results: (Item[] | null)[] = queries.map(() => null);
  const emit = () => {
    if (results.some((r) => r === null)) return;
    const byId = new Map(results.flatMap((r) => r ?? []).map((i) => [i.id, i]));
    onData([...byId.values()].sort((a, b) => a.startAt.getTime() - b.startAt.getTime()));
  };
  const unsubs = queries.map((q, idx) =>
    onSnapshot(
      q,
      (snap) => {
        results[idx] = snap.docs.map((d) => fromSnapshot(d)).filter((x): x is Item => x !== null);
        emit();
      },
      onError,
    ),
  );
  return () => unsubs.forEach((u) => u());
}

export function subscribeItems(uid: string, cutoff: string | null, onData: (items: Item[]) => void, onError: (e: Error) => void): Unsub {
  return subscribeWindowed([query(itemsCol(uid))], cutoff, onData, onError);
}

export function subscribeAgendaItems(agendaId: string, cutoff: string | null, onData: (items: Item[]) => void, onError: (e: Error) => void): Unsub {
  return subscribeWindowed([query(itemsCol('', agendaId))], cutoff, onData, onError);
}

/**
 * Spazio Lavoro visto da un dipendente: le regole gli permettono di leggere solo gli
 * impegni assegnati a lui e quelli per tutto il team, quindi servono due query
 * (una query su tutta la collezione verrebbe rifiutata).
 */
export function subscribeWorkItemsForMember(agendaId: string, uid: string, cutoff: string | null, onData: (items: Item[]) => void, onError: (e: Error) => void): Unsub {
  const col = itemsCol('', agendaId);
  return subscribeWindowed([query(col, where('assignees', 'array-contains', uid)), query(col, where('visibility', '==', 'team'))], cutoff, onData, onError);
}

/** Impegni singoli più vecchi del `cutoff` (per la ricerca nello storico), letti una volta sola. */
export async function fetchOlderItems(uid: string, cutoff: string, spaces: { id: string; mode: 'tutto' | 'dipendente' }[]): Promise<Item[]> {
  const bases: Query<DocumentData>[] = [query(itemsCol(uid))];
  for (const s of spaces) {
    const col = itemsCol('', s.id);
    if (s.mode === 'dipendente') bases.push(query(col, where('assignees', 'array-contains', uid)), query(col, where('visibility', '==', 'team')));
    else bases.push(query(col));
  }
  const snaps = await Promise.all(bases.map((b) => getDocs(query(b, where('date', '<', cutoff)))));
  const byId = new Map(snaps.flatMap((s) => s.docs.map((d) => fromSnapshot(d))).filter((x): x is Item => x !== null).map((i) => [i.id, i]));
  return [...byId.values()];
}

export async function createItem(
  uid: string,
  rawInput: ItemInput,
  timezone: string,
  agenda?: { id: string; authorName: string; work?: WorkFields },
  /** Solo per l'importazione: inizio della serie, date saltate e UID del calendario di origine */
  opts: { anchorDate?: string; skipDates?: string[]; sourceUid?: string } = {},
): Promise<string> {
  const ref = doc(itemsCol(uid, agenda?.id ?? null));
  const anchorDate = opts.anchorDate ?? rawInput.date;
  const skipDates = rawInput.recurrence !== 'none' ? (opts.skipDates ?? []) : [];
  const input = advanceIfRecurringCompleted(snapToSeries(normalizeEnd(rawInput), anchorDate, skipDates), anchorDate, timezone, skipDates);
  const data = {
    ...input,
    ...(skipDates.length ? { skipDates } : {}),
    ...(opts.sourceUid ? { sourceUid: opts.sourceUid } : {}),
    ...(agenda ? { createdBy: uid, createdByName: agenda.authorName.slice(0, 80) } : {}),
    ...(agenda?.work ? { assignees: agenda.work.assignees, visibility: agenda.work.visibility } : {}),
    anchorDate,
    title: input.title.trim(),
    description: input.description.trim(),
    timezone,
    ...derived(input, timezone, anchorDate, skipDates),
    completedAt: input.status === 'completato' ? serverTimestamp() : null,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  await commit(setDoc(ref, data));
  return ref.id;
}

/**
 * Completare una voce ricorrente la sposta alla prossima occorrenza invece di chiuderla.
 * Se la serie è finita (data di fine superata) la voce resta completata.
 */
function advanceIfRecurringCompleted(input: ItemInput, anchorDate: string, timezone: string, skipDates: string[]): ItemInput {
  if (input.recurrence === 'none' || input.status !== 'completato') return input;
  const next = nextRecurringDate(anchorDate, input.date, ruleOf({ ...input, skipDates }), todayKey(timezone));
  return next ? { ...withDate(input, next), status: 'da_fare' } : input;
}

/** `work` va passato solo da un titolare che riassegna l'impegno: altrimenti i campi restano invariati. */
export async function updateItem(uid: string, item: Item, rawInput: ItemInput, work?: WorkFields): Promise<void> {
  const normalized = normalizeEnd(rawInput);
  const seriesChanged = normalized.date !== item.date || ruleChanged(normalized, item);
  const anchorDate = seriesChanged ? normalized.date : (item.anchorDate ?? item.date);
  // Cambiando la serie le eccezioni precedenti non hanno più senso; quelle future restano se la serie è la stessa.
  const skipDates = seriesChanged ? [] : (item.skipDates ?? []);
  const input = advanceIfRecurringCompleted(snapToSeries(normalized, anchorDate, skipDates), anchorDate, item.timezone, skipDates);
  const wasCompleted = item.status === 'completato';
  const isCompleted = input.status === 'completato';
  const fields = changedFields(normalized, item, work);
  await commit(
    updateDoc(itemRef(uid, item), {
      ...input,
      ...lastEdit(uid, item, fields.length ? 'modifica' : 'stato', fields.length ? { fields } : {}),
      ...(work ? { assignees: work.assignees, visibility: work.visibility } : {}),
      anchorDate,
      title: input.title.trim(),
      description: input.description.trim(),
      skipDates,
      ...derived(input, item.timezone, anchorDate, skipDates),
      completedAt: isCompleted ? (wasCompleted ? item.completedAt : serverTimestamp()) : null,
      updatedAt: serverTimestamp(),
    }),
  );
}

export function toInput(item: Item): ItemInput {
  return {
    type: item.type,
    title: item.title,
    description: item.description,
    date: item.date,
    time: item.time,
    endDate: item.endDate ?? null,
    endTime: item.endTime ?? null,
    category: item.category,
    priority: item.priority,
    status: item.status,
    reminderMinutes: item.reminderMinutes,
    extraReminders: item.extraReminders ?? [],
    recurrence: item.recurrence,
    repeatEvery: item.repeatEvery ?? 1,
    repeatDays: item.repeatDays ?? null,
    repeatUntil: item.repeatUntil ?? null,
  };
}

/**
 * Completa una voce. Per le voci ricorrenti l'occorrenza corrente viene chiusa e la voce
 * avanza alla data successiva. Restituisce la nuova data se la voce è stata spostata.
 */
export async function completeItem(uid: string, item: Item): Promise<string | null> {
  await updateItem(uid, item, { ...toInput(item), status: 'completato' });
  return item.recurrence !== 'none' ? nextRecurringDate(item.anchorDate ?? item.date, item.date, ruleOf(item), todayKey(item.timezone)) : null;
}

/**
 * Elimina una sola occorrenza di una serie: la data viene saltata. Se è l'occorrenza corrente
 * la serie avanza alla successiva; se non ce ne sono altre, la voce viene eliminata.
 */
export async function skipOccurrence(uid: string, item: Item, date: string, silent = false): Promise<'skipped' | 'deleted'> {
  const skipDates = [...new Set([...(item.skipDates ?? []), date])].sort().slice(-200);
  const anchorDate = item.anchorDate ?? item.date;
  const rule = ruleOf({ ...item, skipDates });
  const current = occurrenceOnOrAfter(anchorDate, rule, item.date);
  if (!current) {
    await deleteItem(uid, item);
    return 'deleted';
  }
  const input = current !== item.date ? withDate(toInput(item), current) : toInput(item);
  await commit(
    updateDoc(itemRef(uid, item), {
      ...input,
      skipDates,
      ...lastEdit(uid, item, silent ? 'stato' : 'saltato', silent ? {} : { date }),
      ...derived(input, item.timezone, anchorDate, skipDates),
      updatedAt: serverTimestamp(),
    }),
  );
  return 'skipped';
}

/**
 * Modifica una sola occorrenza: la serie la salta e nasce un impegno a sé con le modifiche.
 * Restituisce l'id del nuovo impegno.
 */
export async function detachOccurrence(
  uid: string,
  item: Item,
  date: string,
  changes: ItemInput,
  agenda?: { id: string; authorName: string; work?: WorkFields },
): Promise<string> {
  const single: ItemInput = { ...changes, recurrence: 'none', repeatEvery: 1, repeatDays: null, repeatUntil: null };
  const newId = await createItem(uid, single, item.timezone, agenda ?? (item.agendaId ? { id: item.agendaId, authorName: editorName, work: item.assignees ? { assignees: item.assignees, visibility: item.visibility ?? 'assegnati' } : undefined } : undefined));
  // Gli altri membri ricevono già l'avviso del nuovo impegno: la data saltata non ne genera un secondo.
  await skipOccurrence(uid, item, date, true);
  return newId;
}

export async function reopenItem(uid: string, item: Item): Promise<void> {
  await updateItem(uid, item, { ...toInput(item), status: 'da_fare' });
}

/** Restituisce la data della prossima occorrenza se una voce ricorrente è stata completata. */
export async function setItemStatus(uid: string, item: Item, status: Status): Promise<string | null> {
  if (status === 'completato') return completeItem(uid, item);
  await updateItem(uid, item, { ...toInput(item), status });
  return null;
}

export async function moveItem(uid: string, item: Item, date: string): Promise<void> {
  await updateItem(uid, item, { ...withDate(toInput(item), date), status: item.status === 'completato' ? 'da_fare' : 'rinviato' });
}

export async function deleteItem(uid: string, item: Pick<Item, 'id' | 'agendaId'>): Promise<void> {
  // Negli spazi condivisi prima si firma l'eliminazione, così l'avviso dice chi l'ha fatta.
  if (item.agendaId) {
    try {
      await commit(updateDoc(itemRef(uid, item), { ...lastEdit(uid, item, 'eliminato'), updatedAt: serverTimestamp() }));
    } catch (e) {
      console.warn('Firma eliminazione non riuscita, elimino comunque', e);
    }
  }
  await commit(deleteDoc(itemRef(uid, item)));
}
