import {
  collection,
  deleteDoc,
  where,
  doc,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  type DocumentData,
  type Unsubscribe,
  type QueryDocumentSnapshot,
  type DocumentSnapshot,
} from 'firebase/firestore';
import { getFirebase } from './firebase';
import { DEFAULT_REMINDER_TIME, addDaysKey, diffDaysKey, nextOccurrenceDate, nextRecurringDate, todayKey, zonedToUtc } from './time';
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

/** endDate viene salvata solo se diversa dalla data di inizio. */
function normalizeEnd(input: ItemInput): ItemInput {
  let endDate = input.endDate ?? null;
  if (endDate && endDate <= input.date) endDate = null;
  return { ...input, endDate, endTime: input.endTime ?? null };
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

/** Prossimo istante futuro in cui inviare il promemoria (considera le ricorrenze). */
export function computeRemindAt(
  fields: {
    date: string;
    anchorDate?: string;
    time: string | null;
    timezone: string;
    reminderMinutes: number | null;
    recurrence: Recurrence;
    status: Status;
  },
  now = new Date(),
): Date | null {
  if (fields.reminderMinutes === null || fields.status === 'completato') return null;
  const anchor = fields.anchorDate ?? fields.date;
  for (let step = 0; step < 5000; step++) {
    const date = fields.recurrence === 'none' ? fields.date : nextOccurrenceDate(anchor, fields.recurrence, step);
    if (date < fields.date) continue;
    const at = reminderInstant(date, fields.time, fields.timezone, fields.reminderMinutes);
    if (at.getTime() > now.getTime()) return at;
    if (fields.recurrence === 'none') return null;
  }
  return null;
}

function derived(input: ItemInput, timezone: string, anchorDate: string) {
  const startAt = zonedToUtc(input.date, input.time, timezone);
  const remindAt = computeRemindAt({ ...input, anchorDate, timezone });
  const hasEnd = !!(input.endDate || input.endTime);
  const endAt = hasEnd ? zonedToUtc(input.endDate ?? input.date, input.endTime ?? '23:59', timezone) : null;
  return {
    startAt: Timestamp.fromDate(startAt),
    endAt: endAt ? Timestamp.fromDate(endAt) : null,
    remindAt: remindAt ? Timestamp.fromDate(remindAt) : null,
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

export function subscribeItems(uid: string, onData: (items: Item[]) => void, onError: (e: Error) => void) {
  const q = query(itemsCol(uid), orderBy('startAt', 'asc'));
  return onSnapshot(
    q,
    (snap) => onData(snap.docs.map((d) => fromSnapshot(d)).filter((x): x is Item => x !== null)),
    onError,
  );
}

export function subscribeAgendaItems(agendaId: string, onData: (items: Item[]) => void, onError: (e: Error) => void) {
  const q = query(itemsCol('', agendaId), orderBy('startAt', 'asc'));
  return onSnapshot(
    q,
    (snap) => onData(snap.docs.map((d) => fromSnapshot(d)).filter((x): x is Item => x !== null)),
    onError,
  );
}

/**
 * Spazio Lavoro visto da un dipendente: le regole gli permettono di leggere solo gli
 * impegni assegnati a lui e quelli per tutto il team, quindi servono due query
 * (una query su tutta la collezione verrebbe rifiutata).
 */
export function subscribeWorkItemsForMember(agendaId: string, uid: string, onData: (items: Item[]) => void, onError: (e: Error) => void) {
  let mine: Item[] | null = null;
  let team: Item[] | null = null;
  const emit = () => {
    if (!mine || !team) return;
    const byId = new Map([...team, ...mine].map((i) => [i.id, i]));
    onData([...byId.values()].sort((a, b) => a.startAt.getTime() - b.startAt.getTime()));
  };
  const toItems = (docs: QueryDocumentSnapshot<DocumentData>[]) => docs.map((d) => fromSnapshot(d)).filter((x): x is Item => x !== null);
  const unsubMine = onSnapshot(
    query(itemsCol('', agendaId), where('assignees', 'array-contains', uid)),
    (snap) => {
      mine = toItems(snap.docs);
      emit();
    },
    onError,
  );
  const unsubTeam = onSnapshot(
    query(itemsCol('', agendaId), where('visibility', '==', 'team')),
    (snap) => {
      team = toItems(snap.docs);
      emit();
    },
    onError,
  );
  return () => {
    unsubMine();
    unsubTeam();
  };
}

export async function createItem(
  uid: string,
  rawInput: ItemInput,
  timezone: string,
  agenda?: { id: string; authorName: string; work?: WorkFields; riservato?: boolean },
): Promise<string> {
  const ref = doc(itemsCol(uid, agenda?.id ?? null));
  const anchorDate = rawInput.date;
  const input = advanceIfRecurringCompleted(normalizeEnd(rawInput), anchorDate, timezone);
  const data = {
    ...input,
    ...(agenda ? { createdBy: uid, createdByName: agenda.authorName.slice(0, 80) } : {}),
    ...(agenda?.work ? { assignees: agenda.work.assignees, visibility: agenda.work.visibility } : {}),
    ...(agenda?.work && agenda.riservato ? { riservato: true } : {}),
    anchorDate,
    title: input.title.trim(),
    description: input.description.trim(),
    timezone,
    ...derived(input, timezone, anchorDate),
    completedAt: input.status === 'completato' ? serverTimestamp() : null,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  await commit(setDoc(ref, data));
  return ref.id;
}

/** Completare una voce ricorrente la sposta alla prossima occorrenza invece di chiuderla. */
function advanceIfRecurringCompleted(input: ItemInput, anchorDate: string, timezone: string): ItemInput {
  if (input.recurrence === 'none' || input.status !== 'completato') return input;
  return { ...withDate(input, nextRecurringDate(anchorDate, input.date, input.recurrence, todayKey(timezone))), status: 'da_fare' };
}

/**
 * `work` va passato solo da un titolare che riassegna l'impegno: altrimenti i campi restano invariati.
 * `riservato` (solo spazi Lavoro) va passato solo da chi può cambiarlo: titolare o autore dell'impegno.
 */
export async function updateItem(uid: string, item: Item, rawInput: ItemInput, work?: WorkFields, riservato?: boolean): Promise<void> {
  const seriesChanged = rawInput.date !== item.date || rawInput.recurrence !== item.recurrence;
  const anchorDate = seriesChanged ? rawInput.date : (item.anchorDate ?? item.date);
  const input = advanceIfRecurringCompleted(normalizeEnd(rawInput), anchorDate, item.timezone);
  const wasCompleted = item.status === 'completato';
  const isCompleted = input.status === 'completato';
  await commit(
    updateDoc(itemRef(uid, item), {
      ...input,
      ...(work ? { assignees: work.assignees, visibility: work.visibility } : {}),
      ...(riservato !== undefined && item.agendaId ? { riservato } : {}),
      anchorDate,
      title: input.title.trim(),
      description: input.description.trim(),
      ...derived(input, item.timezone, anchorDate),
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
    recurrence: item.recurrence,
  };
}

/**
 * Completa una voce. Per le voci ricorrenti l'occorrenza corrente viene chiusa e la voce
 * avanza alla data successiva. Restituisce la nuova data se la voce è stata spostata.
 */
export async function completeItem(uid: string, item: Item): Promise<string | null> {
  await updateItem(uid, item, { ...toInput(item), status: 'completato' });
  return item.recurrence !== 'none' ? nextRecurringDate(item.anchorDate ?? item.date, item.date, item.recurrence, todayKey(item.timezone)) : null;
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
  await commit(deleteDoc(itemRef(uid, item)));
}

/** Raccolta con le copie degli impegni di lavoro condivisi con la famiglia (scritte dalle Cloud Functions). */
const familySharesCol = () => collection(getFirebase().db, 'familyShares');

interface SharedWorkDoc {
  type: Item['type'];
  title: string;
  date: string;
  time: string | null;
  timezone: string;
  startAt: Timestamp;
  endDate?: string | null;
  endTime?: string | null;
  endAt?: Timestamp | null;
  recurrence: Recurrence;
  anchorDate?: string;
  status: Status;
}

/** Copia condivisa → Item in sola lettura, senza promemoria né priorità (niente avvisi alla famiglia). */
function fromSharedWork(id: string, d: SharedWorkDoc, ownerUid: string, ownerName: string): Item {
  return {
    id: `fam-${ownerUid}-${id}`,
    agendaId: null,
    type: d.type,
    title: d.title,
    description: '',
    date: d.date,
    time: d.time ?? null,
    timezone: d.timezone,
    startAt: d.startAt.toDate(),
    endDate: d.endDate ?? null,
    endTime: d.endTime ?? null,
    endAt: d.endAt ? d.endAt.toDate() : null,
    category: 'lavoro',
    priority: 'media',
    status: d.status,
    reminderMinutes: null,
    remindAt: null,
    recurrence: d.recurrence,
    anchorDate: d.anchorDate,
    completedAt: null,
    createdAt: null,
    updatedAt: null,
    familyShare: { ownerUid, ownerName },
  };
}

/**
 * Impegni di lavoro che i familiari hanno scelto di condividere con `uid`.
 * Le regole permettono di leggere solo le condivisioni in cui `uid` è tra i familiari.
 */
export function subscribeFamilyWork(uid: string, onData: (items: Item[]) => void, onError: (e: Error) => void) {
  const docs = new Map<string, { id: string; data: SharedWorkDoc }[]>();
  const names = new Map<string, string>();
  const subs = new Map<string, Unsubscribe>();
  const emit = () =>
    onData(
      [...docs]
        .flatMap(([owner, list]) => list.map((d) => fromSharedWork(d.id, d.data, owner, names.get(owner) || 'Familiare')))
        .sort((a, b) => a.startAt.getTime() - b.startAt.getTime()),
    );
  const unsubShares = onSnapshot(
    query(familySharesCol(), where('viewers', 'array-contains', uid)),
    (snap) => {
      names.clear();
      snap.docs.forEach((d) => names.set(d.id, String(d.get('name') ?? '')));
      for (const [owner, unsub] of subs) {
        if (names.has(owner)) continue;
        unsub();
        subs.delete(owner);
        docs.delete(owner);
      }
      for (const owner of names.keys()) {
        if (subs.has(owner)) continue;
        subs.set(
          owner,
          onSnapshot(
            collection(getFirebase().db, 'familyShares', owner, 'lavoro'),
            (s) => {
              docs.set(owner, s.docs.map((d) => ({ id: d.id, data: d.data() as SharedWorkDoc })));
              emit();
            },
            (e) => {
              // Condivisione appena spenta o familiare rimosso: semplicemente non la mostriamo più.
              console.warn('Lavoro condiviso non disponibile', owner, e);
              subs.delete(owner);
              docs.delete(owner);
              emit();
            },
          ),
        );
      }
      emit();
    },
    onError,
  );
  return () => {
    unsubShares();
    subs.forEach((u) => u());
  };
}
