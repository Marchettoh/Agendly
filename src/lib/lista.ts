/**
 * Lista veloce da spuntare: "Da fare oggi" e "Spesa".
 *
 * Le voci stanno in una collezione a parte (`lista`) e non in `items`, di proposito:
 * non hanno orario né promemoria, non compaiono in Agenda e soprattutto non fanno
 * partire l'avviso urgente "nuovo impegno" agli altri membri (la Cloud Function
 * ascolta solo agendas/{id}/items).
 *
 *  - personale:  users/{uid}/lista/{id}     (solo l'utente)
 *  - Casa:       agendas/{agendaId}/lista/{id}  (tutti i familiari, nessun avviso)
 */
import { collection, deleteDoc, doc, onSnapshot, serverTimestamp, setDoc, updateDoc, writeBatch, type DocumentData, type QueryDocumentSnapshot } from 'firebase/firestore';
import { getFirebase } from './firebase';
import { addDaysKey } from './time';

export type ListKind = 'oggi' | 'spesa';

export interface ListEntry {
  id: string;
  text: string;
  list: ListKind;
  /** Giorno della voce "da fare" (YYYY-MM-DD), null per la spesa */
  date: string | null;
  done: boolean;
  createdBy: string;
  createdByName: string;
  doneBy: string | null;
  doneByName: string | null;
  createdAt: Date | null;
  doneAt: Date | null;
}

export const LIST_TEXT_MAX = 140;
/** Le voci "da fare" spuntate restano visibili solo nel loro giorno e poi vengono tolte dopo una settimana. */
export const DONE_RETENTION_DAYS = 7;

const listaCol = (uid: string, agendaId: string | null) =>
  agendaId ? collection(getFirebase().db, 'agendas', agendaId, 'lista') : collection(getFirebase().db, 'users', uid, 'lista');

/** Vedi items.ts: offline non si attende la conferma del server. */
async function commit(write: Promise<void>): Promise<void> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    write.catch((e) => console.error('Sincronizzazione fallita', e));
    return;
  }
  await write;
}

function fromSnapshot(snap: QueryDocumentSnapshot<DocumentData>): ListEntry {
  const d = snap.data({ serverTimestamps: 'estimate' });
  return {
    id: snap.id,
    text: d.text ?? '',
    list: d.list === 'spesa' ? 'spesa' : 'oggi',
    date: d.date ?? null,
    done: !!d.done,
    createdBy: d.createdBy ?? '',
    createdByName: d.createdByName ?? '',
    doneBy: d.doneBy ?? null,
    doneByName: d.doneByName ?? null,
    createdAt: d.createdAt?.toDate?.() ?? null,
    doneAt: d.doneAt?.toDate?.() ?? null,
  };
}

export function subscribeLista(uid: string, agendaId: string | null, onData: (entries: ListEntry[]) => void, onError: (e: Error) => void) {
  return onSnapshot(
    listaCol(uid, agendaId),
    (snap) => onData(snap.docs.map(fromSnapshot).sort((a, b) => (a.createdAt?.getTime() ?? Infinity) - (b.createdAt?.getTime() ?? Infinity))),
    onError,
  );
}

export async function addListEntry(uid: string, agendaId: string | null, list: ListKind, text: string, today: string, authorName: string) {
  const ref = doc(listaCol(uid, agendaId));
  await commit(
    setDoc(ref, {
      text: text.trim().slice(0, LIST_TEXT_MAX),
      list,
      date: list === 'oggi' ? today : null,
      done: false,
      createdBy: uid,
      createdByName: authorName.slice(0, 80),
      doneBy: null,
      doneByName: null,
      doneAt: null,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }),
  );
}

/**
 * Spunta o toglie la spunta. Una voce "da fare" rimasta aperta da un giorno precedente,
 * quando viene spuntata, passa a oggi: così resta visibile nella lista di oggi.
 */
export async function setListEntryDone(uid: string, agendaId: string | null, entry: ListEntry, done: boolean, today: string, authorName: string) {
  await commit(
    updateDoc(doc(listaCol(uid, agendaId), entry.id), {
      done,
      doneBy: done ? uid : null,
      doneByName: done ? authorName.slice(0, 80) : null,
      doneAt: done ? serverTimestamp() : null,
      ...(entry.list === 'oggi' && done && entry.date && entry.date < today ? { date: today } : {}),
      updatedAt: serverTimestamp(),
    }),
  );
}

export async function deleteListEntry(uid: string, agendaId: string | null, id: string) {
  await commit(deleteDoc(doc(listaCol(uid, agendaId), id)));
}

/** Elimina più voci insieme (es. "Togli spuntati" nella spesa, pulizia delle voci vecchie). */
export async function deleteListEntries(uid: string, agendaId: string | null, ids: string[]) {
  if (!ids.length) return;
  const { db } = getFirebase();
  for (let i = 0; i < ids.length; i += 400) {
    const batch = writeBatch(db);
    ids.slice(i, i + 400).forEach((id) => batch.delete(doc(listaCol(uid, agendaId), id)));
    await commit(batch.commit());
  }
}

/**
 * Cosa mostrare in "Da fare oggi": le voci di oggi (aperte e spuntate) e quelle dei giorni
 * precedenti non ancora fatte, che slittano a oggi finché non vengono spuntate.
 */
export function todayView(entries: ListEntry[], today: string) {
  const oggi = entries.filter((e) => e.list === 'oggi');
  const open = oggi.filter((e) => !e.done && (e.date ?? today) <= today);
  const done = oggi.filter((e) => e.done && e.date === today);
  return { open, done };
}

export function shoppingView(entries: ListEntry[]) {
  const spesa = entries.filter((e) => e.list === 'spesa');
  return { open: spesa.filter((e) => !e.done), done: spesa.filter((e) => e.done) };
}

/** Voci "da fare" spuntate da più di una settimana: si possono togliere senza perdere nulla. */
export function staleEntries(entries: ListEntry[], today: string): string[] {
  const limit = addDaysKey(today, -DONE_RETENTION_DAYS);
  return entries.filter((e) => e.list === 'oggi' && e.done && !!e.date && e.date < limit).map((e) => e.id);
}
