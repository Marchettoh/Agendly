import { FieldValue, type Firestore, type WriteBatch } from 'firebase-admin/firestore';

/**
 * Lavoro condiviso con la famiglia.
 *
 * Chi attiva "Condividi il mio lavoro con la famiglia" (users/{uid}.shareWorkWithFamily, spento
 * per default) fa vedere ai familiari delle sue agende di Casa i propri impegni di lavoro, in sola
 * lettura. I familiari non entrano mai nello spazio Lavoro: ricevono una copia ridotta degli
 * impegni in familyShares/{uid}/lavoro/{agendaId__itemId}, scritta solo da queste funzioni.
 *
 * La copia contiene solo ciò che serve a sapere "quando sono al lavoro": titolo, tipo, orari,
 * ricorrenza e stato. Mai descrizione, priorità, colleghi, assegnatari o nome dell'azienda.
 * Gli impegni segnati "riservato" non vengono mai copiati.
 */

export const SHARES = 'familyShares';
export const SHARED_ITEMS = 'lavoro';

export interface WorkItemData {
  type?: string;
  title?: string;
  description?: string;
  date?: string;
  time?: string | null;
  timezone?: string;
  startAt?: unknown;
  endDate?: string | null;
  endTime?: string | null;
  endAt?: unknown;
  recurrence?: string;
  anchorDate?: string;
  status?: string;
  assignees?: string[];
  visibility?: string;
  riservato?: boolean;
}

export interface SpaceData {
  kind?: string;
  members?: string[];
}

const isWork = (a: SpaceData | undefined) => a?.kind === 'lavoro';

/** Id della copia: l'impegno è unico solo dentro la sua agenda. */
export const sharedId = (agendaId: string, itemId: string) => `${agendaId}__${itemId}`;

/** Un impegno di lavoro finisce nella vista di famiglia di `uid` se è suo e non è riservato. */
export function isSharedWith(agenda: SpaceData | undefined, item: WorkItemData | undefined, uid: string): boolean {
  if (!agenda || !item || !isWork(agenda)) return false;
  if (!(agenda.members ?? []).includes(uid)) return false;
  if (item.riservato === true) return false;
  return (item.assignees ?? []).includes(uid);
}

/** Copia ridotta dell'impegno: solo i campi che servono a mostrare quando si è al lavoro. */
export function sharedCopy(agendaId: string, item: WorkItemData) {
  const copy: Record<string, unknown> = {
    agendaId,
    type: item.type ?? 'evento',
    title: item.title ?? 'Impegno di lavoro',
    date: item.date,
    time: item.time ?? null,
    timezone: item.timezone ?? 'Europe/Rome',
    startAt: item.startAt,
    endDate: item.endDate ?? null,
    endTime: item.endTime ?? null,
    endAt: item.endAt ?? null,
    recurrence: item.recurrence ?? 'none',
    status: item.status ?? 'da_fare',
  };
  if (item.anchorDate) copy.anchorDate = item.anchorDate;
  return copy;
}

async function sharingEnabled(db: Firestore, uid: string): Promise<boolean> {
  const snap = await db.collection('users').doc(uid).get();
  return snap.get('shareWorkWithFamily') === true;
}

/** Familiari di `uid`: tutti i membri delle sue agende di Casa, lui escluso. */
export async function familyOf(db: Firestore, uid: string): Promise<string[]> {
  const snap = await db.collection('agendas').where('members', 'array-contains', uid).get();
  const out = new Set<string>();
  for (const d of snap.docs) {
    if (isWork(d.data() as SpaceData)) continue;
    for (const m of (d.get('members') as string[] | undefined) ?? []) if (m !== uid) out.add(m);
  }
  return [...out].sort();
}

async function deleteAll(db: Firestore, uid: string) {
  const ref = db.collection(SHARES).doc(uid);
  const docs = (await ref.collection(SHARED_ITEMS).get()).docs;
  for (let i = 0; i < docs.length; i += 400) {
    const batch = db.batch();
    docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }
  await ref.delete();
}

/**
 * Ricostruisce da zero la condivisione di `uid`: chi può vederla e quali impegni.
 * Se la condivisione è spenta cancella tutto, così i familiari smettono subito di vedere il lavoro.
 */
export async function rebuildShare(db: Firestore, uid: string): Promise<{ viewers: number; items: number }> {
  if (!(await sharingEnabled(db, uid))) {
    await deleteAll(db, uid);
    return { viewers: 0, items: 0 };
  }
  const ref = db.collection(SHARES).doc(uid);
  const profile = await db.collection('users').doc(uid).get();
  const viewers = await familyOf(db, uid);
  await ref.set({ viewers, name: String(profile.get('displayName') ?? '').slice(0, 80), updatedAt: FieldValue.serverTimestamp() });

  const desired = new Map<string, Record<string, unknown>>();
  const spaces = await db.collection('agendas').where('members', 'array-contains', uid).get();
  for (const space of spaces.docs) {
    const agenda = space.data() as SpaceData;
    if (!isWork(agenda)) continue;
    const items = await space.ref.collection('items').where('assignees', 'array-contains', uid).get();
    for (const it of items.docs) {
      const data = it.data() as WorkItemData;
      if (isSharedWith(agenda, data, uid)) desired.set(sharedId(space.id, it.id), sharedCopy(space.id, data));
    }
  }
  const existing = (await ref.collection(SHARED_ITEMS).get()).docs.map((d) => d.id);
  const writes: Array<(b: WriteBatch) => void> = [
    ...existing.filter((id) => !desired.has(id)).map((id) => (b: WriteBatch) => b.delete(ref.collection(SHARED_ITEMS).doc(id))),
    ...[...desired].map(([id, data]) => (b: WriteBatch) => b.set(ref.collection(SHARED_ITEMS).doc(id), data)),
  ];
  for (let i = 0; i < writes.length; i += 400) {
    const batch = db.batch();
    writes.slice(i, i + 400).forEach((w) => w(batch));
    await batch.commit();
  }
  return { viewers: viewers.length, items: desired.size };
}

/** Aggiorna solo l'elenco dei familiari (qualcuno è entrato o uscito da un'agenda di Casa). */
export async function refreshViewers(db: Firestore, uid: string): Promise<void> {
  if (!(await sharingEnabled(db, uid))) return;
  const ref = db.collection(SHARES).doc(uid);
  const snap = await ref.get();
  if (!snap.exists) {
    await rebuildShare(db, uid);
    return;
  }
  await ref.update({ viewers: await familyOf(db, uid), updatedAt: FieldValue.serverTimestamp() });
}

/** Un impegno di uno spazio Lavoro è stato creato, modificato o eliminato. */
export async function syncWorkItem(
  db: Firestore,
  agendaId: string,
  itemId: string,
  before: WorkItemData | undefined,
  after: WorkItemData | undefined,
): Promise<number> {
  const agendaSnap = await db.collection('agendas').doc(agendaId).get();
  const agenda = agendaSnap.exists ? (agendaSnap.data() as SpaceData) : undefined;
  if (agenda && !isWork(agenda)) return 0;
  const people = new Set([...(before?.assignees ?? []), ...(after?.assignees ?? [])]);
  let changed = 0;
  for (const uid of people) {
    const target = db.collection(SHARES).doc(uid).collection(SHARED_ITEMS).doc(sharedId(agendaId, itemId));
    if (isSharedWith(agenda, after, uid) && (await sharingEnabled(db, uid))) {
      await target.set(sharedCopy(agendaId, after!));
      changed++;
    } else if (before) {
      // Se la copia non esiste la delete non fa nulla: non serve leggerla prima.
      await target.delete();
      changed++;
    }
  }
  return changed;
}

/**
 * Cambiano i membri di un'agenda. Casa: cambia chi vede il lavoro dei membri che condividono.
 * Lavoro: chi entra o esce cambia quali impegni sono condivisi, quindi si ricostruisce.
 */
export async function syncMembership(db: Firestore, before: SpaceData | undefined, after: SpaceData | undefined): Promise<void> {
  const prev = before?.members ?? [];
  const next = after?.members ?? [];
  const work = isWork(after ?? before);
  const changed = [...prev.filter((m) => !next.includes(m)), ...next.filter((m) => !prev.includes(m))];
  if (!changed.length) return;
  if (work) {
    for (const uid of changed) await rebuildShare(db, uid);
    return;
  }
  for (const uid of new Set([...prev, ...next])) await refreshViewers(db, uid);
}
