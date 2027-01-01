import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { getCallable, getFirebase } from './firebase';
import { createItem, type WorkFields } from './items';
import type { ImportedEvent } from './icsImport';
import type { Item } from './types';

/** Indirizzo segreto del feed iCal dell'utente (null se non attivo). */
export function subscribeFeedToken(uid: string, onData: (token: string | null) => void) {
  return onSnapshot(
    query(collection(getFirebase().db, 'feedTokens'), where('uid', '==', uid)),
    (snap) => onData(snap.docs[0]?.id ?? null),
    () => onData(null),
  );
}

/** Crea o rinnova (revocando il precedente) l'indirizzo del feed; enable=false lo spegne. */
export async function rotateFeed(enable: boolean): Promise<string | null> {
  const call = await getCallable<{ enable: boolean }, { token: string | null }>('rotateCalendarFeed');
  return (await call({ enable })).data.token;
}

export function feedUrl(token: string, origin = window.location.origin): string {
  return `${origin}/feed/${token}.ics`;
}

/** webcal:// apre direttamente l'iscrizione in Apple Calendario e Outlook. */
export function webcalUrl(token: string, origin = window.location.origin): string {
  return feedUrl(token, origin).replace(/^https?:/, 'webcal:');
}

/** Google Calendar: pagina "Aggiungi calendario da URL" già compilata. */
export function googleSubscribeUrl(token: string, origin = window.location.origin): string {
  return `https://calendar.google.com/calendar/render?cid=${encodeURIComponent(webcalUrl(token, origin))}`;
}

export interface ImportTarget {
  agendaId: string | null;
  authorName: string;
  work?: WorkFields;
}

/**
 * Crea gli impegni importati, saltando quelli già presenti (stesso UID d'origine).
 * Restituisce quanti ne ha creati.
 */
export async function importEvents(
  uid: string,
  events: ImportedEvent[],
  timezone: string,
  existing: Item[],
  target: ImportTarget,
  onProgress?: (done: number) => void,
): Promise<{ created: number; duplicates: number }> {
  const known = new Set(existing.filter((i) => i.agendaId === target.agendaId && i.sourceUid).map((i) => i.sourceUid));
  const todo = events.filter((e) => !known.has(e.sourceUid));
  let created = 0;
  for (let i = 0; i < todo.length; i += 20) {
    await Promise.all(
      todo.slice(i, i + 20).map((e) =>
        createItem(uid, e.input, timezone, target.agendaId ? { id: target.agendaId, authorName: target.authorName, work: target.work } : undefined, {
          anchorDate: e.anchorDate,
          skipDates: e.skipDates,
          sourceUid: e.sourceUid,
        }),
      ),
    );
    created += Math.min(20, todo.length - i);
    onProgress?.(created);
  }
  return { created, duplicates: events.length - todo.length };
}
