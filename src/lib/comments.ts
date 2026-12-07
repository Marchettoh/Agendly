import { addDoc, collection, deleteDoc, doc, limit, onSnapshot, orderBy, query, serverTimestamp } from 'firebase/firestore';
import { getFirebase } from './firebase';

export const COMMENT_MAX = 1000;

export interface Comment {
  id: string;
  by: string;
  name: string;
  text: string;
  createdAt: Date | null;
}

const commentsCol = (agendaId: string, itemId: string) => collection(getFirebase().db, 'agendas', agendaId, 'items', itemId, 'commenti');

/** Commenti di un impegno condiviso, dal più vecchio (ultimi 200). */
export function subscribeComments(agendaId: string, itemId: string, onData: (list: Comment[]) => void, onError: (e: Error) => void) {
  return onSnapshot(
    query(commentsCol(agendaId, itemId), orderBy('createdAt', 'asc'), limit(200)),
    (snap) =>
      onData(
        snap.docs.map((d) => {
          const v = d.data({ serverTimestamps: 'estimate' });
          return { id: d.id, by: v.by, name: v.name ?? '', text: v.text ?? '', createdAt: v.createdAt?.toDate?.() ?? null };
        }),
      ),
    onError,
  );
}

export async function addComment(agendaId: string, itemId: string, uid: string, name: string, text: string): Promise<void> {
  const clean = text.trim().slice(0, COMMENT_MAX);
  if (!clean) return;
  const write = addDoc(commentsCol(agendaId, itemId), { by: uid, name: name.trim().slice(0, 80), text: clean, createdAt: serverTimestamp() });
  // Offline il commento resta in coda e parte al ritorno della rete.
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    write.catch((e) => console.error('Commento non inviato', e));
    return;
  }
  await write;
}

export async function deleteComment(agendaId: string, itemId: string, commentId: string): Promise<void> {
  await deleteDoc(doc(commentsCol(agendaId, itemId), commentId));
}
