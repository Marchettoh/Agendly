/**
 * Lavoro condiviso con la famiglia.
 *
 * Gli impegni di lavoro restano dove sono (spazio Lavoro o agenda personale) e i
 * familiari continuano a non poterli leggere. Chi attiva l'opzione pubblica in ogni
 * sua agenda di Casa una copia ridotta, in sola lettura, di ciascun impegno:
 * titolo, giorno, orario e ripetizione. Descrizione, priorità, assegnatari e
 * promemoria non escono mai dallo spazio Lavoro.
 *
 * Le copie stanno in agendas/{casaId}/familyWork/{uid}_{origine}: le scrive solo il
 * loro autore (e solo se ha attivato l'opzione nel profilo), le leggono i membri della Casa.
 * La sincronizzazione avviene dal dispositivo dell'autore quando l'app è aperta.
 */
import { collection, deleteDoc, doc, getDocs, onSnapshot, query, serverTimestamp, Timestamp, where, writeBatch } from 'firebase/firestore';
import { getFirebase } from './firebase';
import { addDaysKey } from './time';
import type { Agenda, Item, Recurrence } from './types';

const db = () => getFirebase().db;
const familyWorkCol = (casaId: string) => collection(db(), 'agendas', casaId, 'familyWork');

/** Impegni conclusi da più di tanti giorni non vengono condivisi. */
const PAST_DAYS = 30;
/** Limite di sicurezza al numero di copie per agenda di Casa. */
const MAX_SHARED = 300;

export interface FamilyWorkDoc {
  ownerUid: string;
  ownerName: string;
  /** Nome dello spazio Lavoro, null per gli impegni personali di categoria Lavoro */
  sourceName: string | null;
  title: string;
  date: string;
  time: string | null;
  timezone: string;
  startAt: Timestamp;
  endDate: string | null;
  endTime: string | null;
  endAt: Timestamp | null;
  recurrence: Recurrence;
  anchorDate: string;
  /** Impronta dei campi: evita di riscrivere copie già aggiornate */
  sig: string;
}

export interface FamilyWorkEntry {
  id: string;
  data: FamilyWorkDoc;
}

export const familyWorkId = (uid: string, item: Pick<Item, 'id' | 'agendaId'>) => `${uid}_${item.agendaId ?? 'p'}_${item.id}`;

export function subscribeFamilyWork(casaId: string, onData: (list: FamilyWorkEntry[]) => void, onError: (e: Error) => void) {
  return onSnapshot(
    familyWorkCol(casaId),
    (snap) => onData(snap.docs.map((d) => ({ id: d.id, data: d.data({ serverTimestamps: 'estimate' }) as FamilyWorkDoc }))),
    onError,
  );
}

/** Copia vista dai familiari: un evento in sola lettura. */
export function familyWorkItem(entry: FamilyWorkEntry, casa: Agenda): Item {
  const d = entry.data;
  const name = casa.memberNames[d.ownerUid] ?? d.ownerName;
  return {
    id: entry.id,
    agendaId: casa.id,
    type: 'evento',
    title: d.title,
    description: '',
    date: d.date,
    time: d.time,
    timezone: d.timezone,
    startAt: d.startAt.toDate(),
    endDate: d.endDate,
    endTime: d.endTime,
    endAt: d.endAt ? d.endAt.toDate() : null,
    category: 'lavoro',
    priority: 'media',
    status: 'da_fare',
    reminderMinutes: null,
    remindAt: null,
    recurrence: d.recurrence,
    anchorDate: d.anchorDate,
    createdBy: d.ownerUid,
    createdByName: name,
    completedAt: null,
    createdAt: null,
    updatedAt: null,
    sharedWork: { uid: d.ownerUid, name, source: d.sourceName },
  };
}

type Mirror = Omit<FamilyWorkDoc, 'startAt' | 'endAt' | 'sig'> & { startAt: Date; endAt: Date | null; sig: string };

/**
 * Copie che dovrebbero esistere: impegni di lavoro dell'utente (assegnati a lui, per
 * tutto il team o personali di categoria Lavoro) non completati e non troppo vecchi.
 */
export function desiredMirrors(
  workItems: Item[],
  uid: string,
  ownerName: string,
  sourceName: (item: Item) => string | null,
  today: string,
): Map<string, Mirror> {
  const oldest = addDaysKey(today, -PAST_DAYS);
  const out = new Map<string, Mirror>();
  for (const i of workItems) {
    if (i.sharedWork || i.status === 'completato') continue;
    if (i.recurrence === 'none' && (i.endDate ?? i.date) < oldest) continue;
    if (out.size >= MAX_SHARED) break;
    const m = {
      ownerUid: uid,
      ownerName: ownerName.slice(0, 80),
      sourceName: sourceName(i)?.slice(0, 60) ?? null,
      title: i.title.slice(0, 140),
      date: i.date,
      time: i.time,
      timezone: i.timezone,
      startAt: i.startAt,
      endDate: i.endDate ?? null,
      endTime: i.endTime ?? null,
      endAt: i.endAt,
      recurrence: i.recurrence,
      anchorDate: i.anchorDate ?? i.date,
    };
    const sig = JSON.stringify([m.ownerName, m.sourceName, m.title, m.date, m.time, m.timezone, m.startAt.getTime(), m.endDate, m.endTime, m.endAt?.getTime() ?? null, m.recurrence, m.anchorDate]);
    out.set(familyWorkId(uid, i), { ...m, sig });
  }
  return out;
}

/**
 * Allinea le copie dell'utente in ogni agenda di Casa: crea o aggiorna quelle cambiate,
 * elimina quelle che non servono più. Con `desired` vuoto le rimuove tutte.
 */
export async function syncFamilyWork(casaIds: string[], desired: Map<string, Mirror>, existing: Record<string, FamilyWorkEntry[]>, uid: string): Promise<void> {
  const ops: ((b: ReturnType<typeof writeBatch>) => void)[] = [];
  for (const casaId of casaIds) {
    const mine = new Map((existing[casaId] ?? []).filter((e) => e.data.ownerUid === uid).map((e) => [e.id, e.data.sig]));
    for (const [id, m] of desired) {
      if (mine.get(id) === m.sig) continue;
      const ref = doc(familyWorkCol(casaId), id);
      ops.push((b) =>
        b.set(ref, {
          ...m,
          startAt: Timestamp.fromDate(m.startAt),
          endAt: m.endAt ? Timestamp.fromDate(m.endAt) : null,
          updatedAt: serverTimestamp(),
        }),
      );
    }
    for (const id of mine.keys()) {
      if (!desired.has(id)) ops.push((b) => b.delete(doc(familyWorkCol(casaId), id)));
    }
  }
  for (let i = 0; i < ops.length; i += 400) {
    const batch = writeBatch(db());
    ops.slice(i, i + 400).forEach((op) => op(batch));
    await batch.commit();
  }
}

/** Rimuove le copie di un membro da un'agenda di Casa (quando esce o viene rimosso). */
export async function deleteMemberFamilyWork(casaId: string, memberUid: string): Promise<void> {
  const snap = await getDocs(query(familyWorkCol(casaId), where('ownerUid', '==', memberUid)));
  await Promise.all(snap.docs.map((d) => deleteDoc(d.ref)));
}

/** Rimuove tutte le copie di un'agenda di Casa (prima di eliminarla). */
export async function deleteAllFamilyWork(casaId: string): Promise<void> {
  const snap = await getDocs(familyWorkCol(casaId));
  for (let i = 0; i < snap.docs.length; i += 400) {
    const batch = writeBatch(db());
    snap.docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }
}
