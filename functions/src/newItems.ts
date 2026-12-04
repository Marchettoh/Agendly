import { formatInTimeZone } from 'date-fns-tz';
import { it } from 'date-fns/locale';
import { FieldValue, type DocumentReference, type Firestore } from 'firebase-admin/firestore';
import type { Messaging } from 'firebase-admin/messaging';

export interface NewItemData {
  title: string;
  description?: string;
  date: string;
  time: string | null;
  timezone: string;
  startAt?: { toDate(): Date };
  endDate?: string | null;
  endTime?: string | null;
  endAt?: { toDate(): Date } | null;
  priority?: string;
  createdBy?: string;
  createdByName?: string;
  assignees?: string[];
  visibility?: 'assegnati' | 'team';
  /** Impegno creato da un'app esterna collegata (es. il gestionale Frame Lab) */
  source?: string;
}

/** App esterne che possono creare impegni: chi li crea lì riceve l'avviso sul telefono. */
export const EXTERNAL_SOURCES: Record<string, string> = { framelab: 'Frame Lab' };

export function externalSourceName(item: Pick<NewItemData, 'source'>): string | null {
  return (item.source && EXTERNAL_SOURCES[item.source]) || null;
}

export interface AgendaData {
  name?: string;
  kind?: string;
  members?: string[];
  admins?: string[];
  memberNames?: Record<string, string>;
}

const INVALID_TOKEN_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
]);

/**
 * Chi riceve l'avviso di un nuovo impegno: tutti i membri che possono vederlo, tranne chi l'ha creato.
 * Casa: tutti i familiari. Lavoro: i titolari (vedono tutti gli impegni di lavoro), gli assegnatari
 * e, se l'impegno è pubblicato per il team, tutta l'azienda. Gli impegni riservati di un dipendente
 * non arrivano ai colleghi, coerentemente con firestore.rules.
 */
export function newItemRecipients(agenda: AgendaData, item: Pick<NewItemData, 'createdBy' | 'assignees' | 'visibility' | 'source'>): string[] {
  const members = agenda.members ?? [];
  let visible: string[];
  if (agenda.kind !== 'lavoro' || item.visibility === 'team') visible = members;
  else {
    const allowed = new Set([...(agenda.admins ?? []), ...(item.assignees ?? [])]);
    visible = members.filter((uid) => allowed.has(uid));
  }
  // Creato dall'app Agendly: chi lo crea lo sa già. Creato da un'app esterna: avvisa anche lui.
  if (externalSourceName(item as Pick<NewItemData, 'source'>)) return visible;
  return visible.filter((uid) => uid !== item.createdBy);
}

/** Testo dell'avviso: "Nuovo impegno · Titolo", sotto chi l'ha aggiunto, quando e in quale agenda. */
export function buildNewItemMessage(itemId: string, item: NewItemData, agendaName: string | undefined, uid: string) {
  const tz = item.timezone || 'Europe/Rome';
  const start = item.startAt?.toDate();
  const fmt = (d: Date, pattern: string) => formatInTimeZone(d, tz, pattern, { locale: it });
  let when = '';
  if (start) {
    when = item.time ? fmt(start, 'EEEE d MMMM, HH:mm') : `${fmt(start, 'EEEE d MMMM')} (in giornata)`;
    const end = item.endAt?.toDate();
    if (end) {
      if (item.endDate) when += ` → ${fmt(end, item.endTime ? 'EEEE d MMMM, HH:mm' : 'EEEE d MMMM')}`;
      else if (item.endTime) when += `–${fmt(end, 'HH:mm')}`;
    }
    when = when.charAt(0).toUpperCase() + when.slice(1);
  }
  const author = item.createdByName?.trim() || 'Un membro';
  const ext = externalSourceName(item);
  const where = agendaName ? ` in ${agendaName}` : '';
  const who =
    ext && (!item.createdBy || uid === item.createdBy)
      ? `Hai aggiunto un impegno da ${ext}${where}`
      : `${author} ha aggiunto un impegno${where}${ext ? ` (da ${ext})` : ''}`;
  return {
    kind: 'nuovo',
    title: `Nuovo impegno · ${item.title}`,
    body: [who, when, item.description?.slice(0, 120) ?? '']
      .filter(Boolean)
      .join('\n'),
    itemTitle: item.title,
    itemId,
    uid,
    tag: `nuovo-${itemId}`,
    urgent: 'true',
    time: String(Date.now()),
  };
}

export interface DeliveryReport {
  recipients: string[];
  /** Membri con almeno un dispositivo che ha accettato la notifica */
  delivered: string[];
  /** Membri senza notifiche attive su nessun dispositivo */
  noDevice: string[];
  /** Membri con dispositivi registrati ma invio rifiutato */
  failed: string[];
  sent: number;
}

interface SendTarget {
  /** Documento esito, fa anche da lucchetto contro i trigger ripetuti */
  reportRef: DocumentReference;
  recipients: string[];
  agendaName?: string;
  memberNames?: Record<string, string>;
}

async function sendNewItemAlert(db: Firestore, messaging: Messaging, target: SendTarget, itemId: string, item: NewItemData): Promise<DeliveryReport | null> {
  const { reportRef, recipients } = target;
  try {
    await reportRef.create({ createdBy: item.createdBy ?? null, status: 'invio', recipients, createdAt: FieldValue.serverTimestamp() });
  } catch (e) {
    if ((e as { code?: number }).code === 6) return null; // ALREADY_EXISTS: già inviato
    throw e;
  }

  const report: DeliveryReport = { recipients, delivered: [], noDevice: [], failed: [], sent: 0 };
  await Promise.all(
    recipients.map(async (uid) => {
      const userRef = db.collection('users').doc(uid);
      const tokens = (await userRef.collection('fcmTokens').get()).docs.map((d) => d.id);
      if (!tokens.length) {
        report.noDevice.push(uid);
        return;
      }
      try {
        const res = await messaging.sendEachForMulticast({
          tokens,
          data: buildNewItemMessage(itemId, item, target.agendaName, uid),
          // Priorità massima: il push service consegna subito anche con il dispositivo in risparmio energetico.
          webpush: { headers: { Urgency: 'high', TTL: '86400' } },
          android: { priority: 'high', ttl: 86_400_000 },
          apns: { headers: { 'apns-priority': '10', 'apns-push-type': 'alert' } },
        });
        const invalid = res.responses
          .map((r, i) => (!r.success && r.error && INVALID_TOKEN_CODES.has(r.error.code) ? tokens[i] : null))
          .filter((t): t is string => t !== null);
        await Promise.all(invalid.map((t) => userRef.collection('fcmTokens').doc(t).delete()));
        report.sent += res.successCount;
        if (res.successCount > 0) report.delivered.push(uid);
        else if (invalid.length === tokens.length) report.noDevice.push(uid);
        else report.failed.push(uid);
      } catch (e) {
        console.error(`Avviso nuovo impegno: invio a ${uid} non riuscito`, e);
        report.failed.push(uid);
      }
    }),
  );

  const names = target.memberNames ?? {};
  await reportRef.set(
    {
      status: 'inviato',
      delivered: report.delivered,
      noDevice: report.noDevice,
      failed: report.failed,
      noDeviceNames: report.noDevice.map((uid) => names[uid] ?? 'Membro'),
      failedNames: report.failed.map((uid) => names[uid] ?? 'Membro'),
      sent: report.sent,
      sentAt: FieldValue.serverTimestamp(),
    },
    { merge: true },
  );
  return report;
}

/**
 * Invia l'avviso urgente di un nuovo impegno a tutti i destinatari e salva l'esito in
 * agendas/{agendaId}/avvisi/{itemId} (leggibile da chi ha creato l'impegno).
 */
export async function notifyNewItem(db: Firestore, messaging: Messaging, agendaId: string, itemId: string, item: NewItemData): Promise<DeliveryReport | null> {
  const agendaSnap = await db.collection('agendas').doc(agendaId).get();
  if (!agendaSnap.exists) return null;
  const agenda = agendaSnap.data() as AgendaData;
  const reportRef = db.collection('agendas').doc(agendaId).collection('avvisi').doc(itemId);
  return sendNewItemAlert(db, messaging, { reportRef, recipients: newItemRecipients(agenda, item), agendaName: agenda.name, memberNames: agenda.memberNames }, itemId, item);
}

/**
 * Impegno aggiunto all'agenda personale da un'app esterna (es. Frame Lab):
 * l'avviso arriva sui dispositivi del proprietario. Gli impegni creati nell'app Agendly non generano avvisi.
 */
export async function notifyExternalPersonalItem(db: Firestore, messaging: Messaging, uid: string, itemId: string, item: NewItemData): Promise<DeliveryReport | null> {
  if (!externalSourceName(item)) return null;
  const reportRef = db.collection('users').doc(uid).collection('avvisi').doc(itemId);
  return sendNewItemAlert(db, messaging, { reportRef, recipients: [uid] }, itemId, { ...item, createdBy: item.createdBy ?? uid });
}
