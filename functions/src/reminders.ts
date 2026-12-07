import { it } from 'date-fns/locale';
import { formatInTimeZone, fromZonedTime } from 'date-fns-tz';
import type { Firestore, QueryDocumentSnapshot, Timestamp } from 'firebase-admin/firestore';
import type { Messaging } from 'firebase-admin/messaging';

import { occurrences, type Frequency } from './shared/recurrence';

type Recurrence = Frequency;

interface ItemData {
  title: string;
  description?: string;
  date: string;
  time: string | null;
  timezone: string;
  startAt: Timestamp;
  priority: 'bassa' | 'media' | 'alta' | 'urgente';
  status: string;
  reminderMinutes: number | null;
  remindAt: Timestamp | null;
  recurrence: Recurrence;
  repeatEvery?: number | null;
  repeatDays?: number[] | null;
  repeatUntil?: string | null;
  skipDates?: string[];
  extraReminders?: number[];
  remindOffset?: number | null;
  anchorDate?: string;
  endDate?: string | null;
  endTime?: string | null;
  endAt?: Timestamp | null;
  assignees?: string[];
  visibility?: 'assegnati' | 'team';
}

/**
 * Destinatari di un promemoria in un'agenda condivisa. Casa: tutti i familiari.
 * Lavoro: solo gli assegnatari ancora membri (o tutto il team se pubblicato per il team);
 * i titolari non ricevono le notifiche degli impegni assegnati ai dipendenti.
 */
export function sharedRecipients(agenda: { kind?: string; members?: string[] }, item: Pick<ItemData, 'assignees' | 'visibility'>): string[] {
  const members = agenda.members ?? [];
  if (agenda.kind !== 'lavoro' || item.visibility === 'team') return members;
  return (item.assignees ?? []).filter((uid) => members.includes(uid));
}

// Deve restare allineato a src/lib/items.ts e src/lib/time.ts dell'app web.
const DEFAULT_REMINDER_TIME = '09:00';
const INVALID_TOKEN_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
]);

function reminderInstant(date: string, time: string | null, tz: string, minutes: number): Date {
  return new Date(fromZonedTime(`${date}T${time ?? DEFAULT_REMINDER_TIME}:00`, tz).getTime() - minutes * 60_000);
}

/** Anticipi dei promemoria (principale + aggiuntivi), dal più lontano. Allineato a src/lib/items.ts. */
function offsetsOf(item: Pick<ItemData, 'reminderMinutes' | 'extraReminders'>): number[] {
  const all = [item.reminderMinutes, ...(item.extraReminders ?? [])].filter((m): m is number => typeof m === 'number' && m > 0);
  return [...new Set(all)].sort((a, b) => b - a);
}

/** Prossimo promemoria (data dell'occorrenza, istante e anticipo) successivo a `after`. */
export function nextReminder(item: ItemData, after: Date): { date: string; at: Date; offset: number } | null {
  const offsets = offsetsOf(item);
  if (!offsets.length || item.status === 'completato') return null;
  const rule = { recurrence: item.recurrence, repeatEvery: item.repeatEvery, repeatDays: item.repeatDays, repeatUntil: item.repeatUntil, skipDates: item.skipDates };
  const dates = item.recurrence === 'none' ? [item.date] : occurrences(item.anchorDate ?? item.date, rule, item.date, '9999-12-31', 400);
  let best: { date: string; at: Date; offset: number } | null = null;
  for (const date of dates) {
    const start = reminderInstant(date, item.time, item.timezone, 0).getTime();
    if (best && start - offsets[0] * 60_000 > best.at.getTime()) break;
    for (const offset of offsets) {
      const at = start - offset * 60_000;
      if (at > after.getTime() && (!best || at < best.at.getTime())) best = { date, at: new Date(at), offset };
    }
  }
  return best;
}

/** Occorrenza a cui si riferisce il promemoria scattato a `remindAt`. */
function occurrenceFor(item: ItemData, remindAt: Date): { date: string; start: Date } {
  const target = new Date(remindAt.getTime() + (item.remindOffset ?? item.reminderMinutes ?? 0) * 60_000);
  const date = formatInTimeZone(target, item.timezone, 'yyyy-MM-dd');
  return { date, start: fromZonedTime(`${date}T${item.time ?? '00:00'}:00`, item.timezone) };
}

/** Notifica: il sistema mostra già "Agendly" in alto; titolo = impegno, sotto orario, agenda e descrizione. */
export function buildMessage(id: string, item: ItemData, remindAt: Date, uid = '', agendaName?: string) {
  const { start } = occurrenceFor(item, remindAt);
  const tz = item.timezone;
  const fmt = (d: Date, pattern: string) => formatInTimeZone(d, tz, pattern, { locale: it });
  let when = item.time ? fmt(start, 'EEEE d MMMM, HH:mm') : `${fmt(start, 'EEEE d MMMM')} (in giornata)`;
  if (item.endAt && item.startAt) {
    const end = new Date(item.endAt.toMillis() + (start.getTime() - item.startAt.toMillis()));
    if (item.endDate) when += ` → ${fmt(end, item.endTime ? 'EEEE d MMMM, HH:mm' : 'EEEE d MMMM')}`;
    else if (item.endTime) when += `–${fmt(end, 'HH:mm')}`;
  }
  when = when.charAt(0).toUpperCase() + when.slice(1);
  const urgent = item.priority === 'urgente';
  return {
    title: urgent ? `Urgente · ${item.title}` : item.title,
    body: [when, agendaName ? `Agenda: ${agendaName}` : '', item.description?.slice(0, 120) ?? ''].filter(Boolean).join('\n'),
    itemTitle: item.title,
    itemId: id,
    uid,
    tag: `${id}-${remindAt.getTime()}`,
    urgent: String(urgent),
    time: String(start.getTime()),
  };
}

async function processOne(db: Firestore, messaging: Messaging, snap: QueryDocumentSnapshot, now: Date) {
  const item = snap.data() as ItemData;
  const parent = snap.ref.parent.parent;
  if (!parent || !item.remindAt) return { sent: 0 };
  const remindAt = item.remindAt.toDate();
  // Dopo questo promemoria: il successivo della stessa occorrenza (altro anticipo) o di quella dopo.
  const next = nextReminder(item, now);
  const nextRemindAt = next?.at ?? null;

  // Prenota l'occorrenza prima di inviare: un'esecuzione concorrente non la ritrova più scaduta.
  const claimed = await db.runTransaction(async (tx) => {
    const fresh = await tx.get(snap.ref);
    const current = fresh.get('remindAt') as Timestamp | null | undefined;
    if (!fresh.exists || !current || current.toMillis() !== remindAt.getTime()) return false;
    tx.update(snap.ref, { remindAt: nextRemindAt, remindOffset: next?.offset ?? null });
    return true;
  });
  if (!claimed) return { sent: 0 };

  // I promemoria scaduti da più di 6 ore (es. dopo un'interruzione) non vengono inviati.
  const stale = now.getTime() - remindAt.getTime() > 6 * 3_600_000;
  if (item.status === 'completato' || stale) return { sent: 0 };

  // Voci personali: solo il proprietario. Agende condivise: vedi sharedRecipients.
  let recipients = [parent.id];
  let agendaName: string | undefined;
  if (parent.parent.id === 'agendas') {
    const agenda = await parent.get();
    recipients = sharedRecipients({ kind: agenda.get('kind') as string | undefined, members: agenda.get('members') as string[] | undefined }, item);
    agendaName = agenda.get('name') as string | undefined;
  }

  let sent = 0;
  let attempts = 0;
  let failures = 0;
  let lastError: unknown;
  for (const uid of recipients) {
    const userRef = db.collection('users').doc(uid);
    const tokens = (await userRef.collection('fcmTokens').get()).docs.map((d) => d.id);
    if (!tokens.length) continue;
    attempts++;
    const data = buildMessage(snap.id, item, remindAt, uid, agendaName);
    let res: Awaited<ReturnType<Messaging['sendEachForMulticast']>>;
    try {
      res = await messaging.sendEachForMulticast({
        tokens,
        data,
        webpush: { headers: { Urgency: data.urgent === 'true' ? 'high' : 'normal', TTL: '86400' } },
      });
    } catch (e) {
      failures++;
      lastError = e;
      continue;
    }
    const invalid = res.responses
      .map((r, i) => (!r.success && r.error && INVALID_TOKEN_CODES.has(r.error.code) ? tokens[i] : null))
      .filter((t): t is string => t !== null);
    await Promise.all(invalid.map((t) => userRef.collection('fcmTokens').doc(t).delete()));
    sent += res.successCount;
  }

  if (attempts > 0 && failures === attempts) {
    // Invio non riuscito: ripristina il promemoria così verrà ritentato al prossimo giro.
    await db.runTransaction(async (tx) => {
      const fresh = await tx.get(snap.ref);
      const current = (fresh.get('remindAt') as Timestamp | null | undefined)?.toMillis() ?? null;
      if (fresh.exists && current === (nextRemindAt?.getTime() ?? null)) tx.update(snap.ref, { remindAt: item.remindAt, remindOffset: item.remindOffset ?? null });
    });
    throw lastError;
  }
  return { sent };
}

/** Invia le notifiche dei promemoria scaduti e programma le ricorrenze successive. */
export async function processDueReminders(db: Firestore, messaging: Messaging, now = new Date()) {
  const { Timestamp } = await import('firebase-admin/firestore');
  const due = await db.collectionGroup('items').where('remindAt', '<=', Timestamp.fromDate(now)).limit(500).get();
  let sent = 0;
  for (const doc of due.docs) {
    try {
      sent += (await processOne(db, messaging, doc, now)).sent;
    } catch (e) {
      console.error(`Errore promemoria ${doc.ref.path}`, e);
    }
  }
  return { processed: due.size, sent };
}
