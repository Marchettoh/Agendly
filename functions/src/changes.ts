import { formatInTimeZone } from 'date-fns-tz';
import { it } from 'date-fns/locale';
import type { Firestore } from 'firebase-admin/firestore';
import type { Messaging } from 'firebase-admin/messaging';
import { newItemRecipients, type AgendaData, type NewItemData } from './newItems';

/** Ultima modifica scritta dall'app sugli impegni delle agende condivise. */
export interface LastEdit {
  by: string;
  name?: string;
  kind: 'modifica' | 'stato' | 'eliminato' | 'saltato';
  /** Cosa è cambiato (solo per "modifica"): titolo, descrizione, data, orario, ripetizione, assegnatari */
  fields?: string[];
  /** Occorrenza annullata (solo per "saltato") */
  date?: string;
  at?: { toMillis(): number };
}

export interface SharedItem extends NewItemData {
  lastEdit?: LastEdit;
}

export interface CommentData {
  by: string;
  name?: string;
  text: string;
}

const INVALID_TOKEN_CODES = new Set(['messaging/registration-token-not-registered', 'messaging/invalid-registration-token']);

const FIELD_LABELS: Record<string, string> = {
  titolo: 'il titolo',
  descrizione: 'la descrizione',
  data: 'la data',
  orario: "l'orario",
  ripetizione: 'la ripetizione',
  assegnatari: 'chi partecipa',
};

function joinIt(parts: string[]): string {
  if (parts.length <= 1) return parts[0] ?? '';
  return `${parts.slice(0, -1).join(', ')} e ${parts[parts.length - 1]}`;
}

function whenOf(item: NewItemData): string {
  const tz = item.timezone || 'Europe/Rome';
  const start = item.startAt?.toDate();
  if (!start) return '';
  const s = formatInTimeZone(start, tz, item.time ? 'EEEE d MMMM, HH:mm' : 'EEEE d MMMM', { locale: it });
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function dayLabel(date: string): string {
  const d = new Date(`${date}T12:00:00Z`);
  return formatInTimeZone(d, 'UTC', 'EEEE d MMMM', { locale: it });
}

/**
 * Decide se una modifica merita un avviso: solo modifiche fatte da una persona (non il cambio di stato,
 * non l'avanzamento automatico delle ricorrenze) e una volta sola per scrittura.
 */
export function changeToNotify(before: SharedItem | undefined, after: SharedItem | undefined): LastEdit | null {
  const edit = after?.lastEdit;
  if (!edit || !edit.by) return null;
  if (edit.kind !== 'modifica' && edit.kind !== 'saltato') return null;
  const prevAt = before?.lastEdit?.at?.toMillis?.() ?? null;
  const at = edit.at?.toMillis?.() ?? null;
  if (prevAt !== null && at !== null && prevAt === at) return null;
  if (edit.kind === 'modifica' && !(edit.fields ?? []).length) return null;
  return edit;
}

/** Chi riceve l'avviso: chi poteva vedere l'impegno prima o dopo la modifica, tranne chi l'ha fatta. */
export function changeRecipients(agenda: AgendaData, before: SharedItem | undefined, after: SharedItem | undefined, editor: string): string[] {
  const set = new Set<string>();
  for (const item of [before, after]) {
    if (!item) continue;
    for (const uid of newItemRecipients(agenda, { ...item, createdBy: editor })) set.add(uid);
  }
  return [...set];
}

export function buildChangeMessage(itemId: string, item: SharedItem, edit: LastEdit, agendaName: string | undefined, uid: string) {
  const author = edit.name?.trim() || 'Un membro';
  const where = agendaName ? ` in ${agendaName}` : '';
  let title: string;
  let body: string;
  if (edit.kind === 'eliminato') {
    title = `Impegno eliminato · ${item.title}`;
    body = [`${author} ha eliminato l'impegno${where}`, whenOf(item)].filter(Boolean).join('\n');
  } else if (edit.kind === 'saltato') {
    title = `Impegno annullato · ${item.title}`;
    body = `${author} ha annullato l'impegno di ${edit.date ? dayLabel(edit.date) : 'una data'}${where}`;
  } else {
    const what = joinIt((edit.fields ?? []).map((f) => FIELD_LABELS[f] ?? f));
    title = `Impegno modificato · ${item.title}`;
    body = [`${author} ha cambiato ${what || "l'impegno"}${where}`, whenOf(item)].filter(Boolean).join('\n');
  }
  return {
    kind: edit.kind,
    title,
    body,
    itemTitle: item.title,
    // Un impegno eliminato non si può più aprire: la notifica porta a Oggi.
    itemId: edit.kind === 'eliminato' ? '' : itemId,
    uid,
    tag: `modifica-${itemId}`,
    urgent: 'false',
    time: String(Date.now()),
  };
}

export function buildCommentMessage(itemId: string, item: NewItemData, comment: CommentData, agendaName: string | undefined, uid: string) {
  const author = comment.name?.trim() || 'Un membro';
  return {
    kind: 'commento',
    title: `${author} ha commentato · ${item.title}`,
    body: [comment.text.slice(0, 160), agendaName ?? ''].filter(Boolean).join('\n'),
    itemTitle: item.title,
    itemId,
    uid,
    tag: `commento-${itemId}`,
    urgent: 'false',
    time: String(Date.now()),
  };
}

/** Invia un messaggio dati a tutti i dispositivi dei destinatari; ripulisce i token non più validi. */
export async function sendToUsers(db: Firestore, messaging: Messaging, uids: string[], build: (uid: string) => Record<string, string>): Promise<number> {
  let sent = 0;
  await Promise.all(
    uids.map(async (uid) => {
      const userRef = db.collection('users').doc(uid);
      const tokens = (await userRef.collection('fcmTokens').get()).docs.map((d) => d.id);
      if (!tokens.length) return;
      try {
        const res = await messaging.sendEachForMulticast({
          tokens,
          data: build(uid),
          webpush: { headers: { Urgency: 'normal', TTL: '86400' } },
          android: { priority: 'normal', ttl: 86_400_000 },
        });
        sent += res.successCount;
        const invalid = res.responses
          .map((r, i) => (!r.success && r.error && INVALID_TOKEN_CODES.has(r.error.code) ? tokens[i] : null))
          .filter((t): t is string => t !== null);
        await Promise.all(invalid.map((t) => userRef.collection('fcmTokens').doc(t).delete()));
      } catch (e) {
        console.error(`Avviso a ${uid} non riuscito`, e);
      }
    }),
  );
  return sent;
}

async function agendaOf(db: Firestore, agendaId: string): Promise<AgendaData | null> {
  const snap = await db.collection('agendas').doc(agendaId).get();
  return snap.exists ? (snap.data() as AgendaData) : null;
}

/** Impegno modificato o una sua occorrenza annullata. */
export async function notifyItemChanged(db: Firestore, messaging: Messaging, agendaId: string, itemId: string, before: SharedItem | undefined, after: SharedItem | undefined) {
  const edit = changeToNotify(before, after);
  if (!edit || !after) return null;
  const agenda = await agendaOf(db, agendaId);
  if (!agenda) return null;
  const recipients = changeRecipients(agenda, before, after, edit.by);
  const sent = await sendToUsers(db, messaging, recipients, (uid) => buildChangeMessage(itemId, after, edit, agenda.name, uid));
  return { recipients, sent, kind: edit.kind };
}

/** Impegno eliminato da un membro (l'app scrive lastEdit "eliminato" subito prima di cancellarlo). */
export async function notifyItemDeleted(db: Firestore, messaging: Messaging, agendaId: string, itemId: string, item: SharedItem | undefined) {
  const edit = item?.lastEdit;
  if (!item || !edit || edit.kind !== 'eliminato' || !edit.by) return null;
  const agenda = await agendaOf(db, agendaId);
  if (!agenda) return null;
  const recipients = changeRecipients(agenda, item, undefined, edit.by);
  const sent = await sendToUsers(db, messaging, recipients, (uid) => buildChangeMessage(itemId, item, edit, agenda.name, uid));
  return { recipients, sent };
}

/** Nuovo commento: avviso a chi vede l'impegno, tranne chi ha scritto. */
export async function notifyNewComment(db: Firestore, messaging: Messaging, agendaId: string, itemId: string, comment: CommentData) {
  const [agenda, itemSnap] = await Promise.all([agendaOf(db, agendaId), db.collection('agendas').doc(agendaId).collection('items').doc(itemId).get()]);
  if (!agenda || !itemSnap.exists) return null;
  const item = itemSnap.data() as NewItemData;
  const recipients = newItemRecipients(agenda, { ...item, createdBy: comment.by });
  const sent = await sendToUsers(db, messaging, recipients, (uid) => buildCommentMessage(itemId, item, comment, agenda.name, uid));
  return { recipients, sent };
}

/** I commenti non sopravvivono all'impegno. */
export async function deleteComments(db: Firestore, agendaId: string, itemId: string) {
  await db.recursiveDelete(db.collection('agendas').doc(agendaId).collection('items').doc(itemId).collection('commenti'));
}
