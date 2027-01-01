import { formatInTimeZone } from 'date-fns-tz';
import type { Firestore, Timestamp } from 'firebase-admin/firestore';
import type { Messaging } from 'firebase-admin/messaging';
import { addDays } from './shared/recurrence';

/**
 * "Hai segnato l'entrata?": se un turno importato dal foglio orari è iniziato da 10 minuti e nessuno
 * ha timbrato, avvisa chi lavora e i familiari con cui condivide le ore. Una volta sola per turno.
 *
 * Vale solo per chi ha attivato le presenze. I turni si riconoscono da sourceUid "turno:…"
 * (vedi src/lib/turni.ts dell'app).
 */
export const GRACE_MINUTES = 10;
/** Oltre questo ritardo l'avviso non serve più (es. funzione ferma, presenze attivate a turno iniziato). */
const MAX_LATE_MINUTES = 60;
/** Chi timbra un po' prima dell'inizio ha comunque segnato l'entrata di questo turno. */
const EARLY_MINUTES = 60;
/** Come FORGOTTEN_HOURS nell'app: un turno aperto da più tempo è un'uscita dimenticata, non una presenza. */
const FORGOTTEN_MINUTES = 14 * 60;
const MINUTE = 60_000;

const INVALID_TOKEN_CODES = new Set(['messaging/registration-token-not-registered', 'messaging/invalid-registration-token']);

interface Punch {
  start: Timestamp;
  end: Timestamp | null;
}

/** true se una timbratura copre l'inizio del turno. */
export function hasClockedIn(punches: Punch[], shiftStart: number, now: number): boolean {
  return punches.some((p) => {
    if (!p.end) return now - p.start.toMillis() <= FORGOTTEN_MINUTES * MINUTE;
    return p.start.toMillis() >= shiftStart - EARLY_MINUTES * MINUTE || p.end.toMillis() > shiftStart;
  });
}

export function buildClockInMessage(uid: string, worker: { uid: string; name: string }, shiftId: string, startsAt: Date, tz: string) {
  const time = formatInTimeZone(startsAt, tz, 'HH:mm');
  const mine = uid === worker.uid;
  return {
    kind: 'presenza',
    title: mine ? 'Hai segnato l’entrata?' : `${worker.name}: manca l’entrata`,
    body: mine ? `Il turno delle ${time} è iniziato. Tocca per timbrare.` : `Il turno delle ${time} è iniziato e l’entrata non è segnata. Puoi segnarla tu.`,
    uid,
    tag: `presenza-${shiftId}`,
    urgent: 'true',
    time: String(startsAt.getTime()),
  };
}

async function send(db: Firestore, messaging: Messaging, uid: string, data: Record<string, string>): Promise<number> {
  const col = db.collection('users').doc(uid).collection('fcmTokens');
  const tokens = (await col.get()).docs.map((d) => d.id);
  if (!tokens.length) return 0;
  const res = await messaging.sendEachForMulticast({ tokens, data, webpush: { headers: { Urgency: 'high', TTL: '3600' } } });
  await Promise.all(res.responses.map((r, i) => (!r.success && r.error && INVALID_TOKEN_CODES.has(r.error.code) ? col.doc(tokens[i]).delete() : null)));
  return res.successCount;
}

async function remindUser(db: Firestore, messaging: Messaging, uid: string, ore: { agendaId?: string | null; timezone?: string }, now: Date): Promise<number> {
  const tz = ore.timezone || 'Europe/Rome';
  const today = formatInTimeZone(now, tz, 'yyyy-MM-dd');
  // Anche ieri: un turno iniziato poco prima di mezzanotte.
  const days = [addDays(today, -1), today];
  const userRef = db.collection('users').doc(uid);
  const agendas = (await db.collection('agendas').where('members', 'array-contains', uid).get()).docs;
  const found = await Promise.all([userRef, ...agendas.map((a) => a.ref)].map((ref) => ref.collection('items').where('date', 'in', days).get()));

  const due = found
    .flatMap((s) => s.docs)
    .filter((d) => {
      if (!String(d.get('sourceUid') ?? '').startsWith('turno:') || !d.get('time') || ['completato', 'rinviato'].includes(d.get('status'))) return false;
      // Negli spazi condivisi ci sono anche i turni degli altri.
      if (d.ref.parent.parent?.parent.id === 'agendas') {
        const assignees = d.get('assignees') as string[] | undefined;
        if (assignees?.length ? !assignees.includes(uid) : d.get('createdBy') !== uid) return false;
      }
      const late = (now.getTime() - (d.get('startAt') as Timestamp).toMillis()) / MINUTE;
      return late >= GRACE_MINUTES && late < MAX_LATE_MINUTES;
    });
  if (!due.length) return 0;

  const col = userRef.collection('timbrature');
  const [open, closed] = await Promise.all([col.doc('aperta').get(), col.where('date', 'in', days).get()]);
  const punches = [...(open.exists ? [open.data() as Punch] : []), ...closed.docs.filter((d) => d.id !== 'aperta').map((d) => d.data() as Punch)];

  const home = agendas.find((a) => a.id === ore.agendaId && a.get('kind') !== 'lavoro');
  const name = (home?.get('memberNames') as Record<string, string> | undefined)?.[uid] || 'Un familiare';
  const recipients = [...new Set([uid, ...((home?.get('members') as string[] | undefined) ?? [])])];

  let sent = 0;
  for (const shift of due) {
    const startsAt = (shift.get('startAt') as Timestamp).toDate();
    if (hasClockedIn(punches, startsAt.getTime(), now.getTime())) continue;
    // Prenota l'avviso prima di inviarlo: lo stesso orario importato due volte avvisa una volta sola.
    const key = String(startsAt.getTime());
    const lock = userRef.collection('avvisiPresenze').doc('entrata');
    const claimed = await db.runTransaction(async (tx) => {
      const done = ((await tx.get(lock)).get('shifts') as string[] | undefined) ?? [];
      if (done.includes(key)) return false;
      tx.set(lock, { shifts: [...done, key].slice(-10) });
      return true;
    });
    if (!claimed) continue;
    for (const to of recipients) {
      try {
        sent += await send(db, messaging, to, buildClockInMessage(to, { uid, name }, key, startsAt, tz));
      } catch (e) {
        console.error(`Avviso entrata: invio a ${to} non riuscito`, e);
      }
    }
  }
  return sent;
}

export async function remindMissingClockIns(db: Firestore, messaging: Messaging, now = new Date()): Promise<{ users: number; sent: number }> {
  const all = await db.collectionGroup('ore').get();
  const active = all.docs.filter((d) => d.id === 'impostazioni' && d.get('enabled') === true);
  let sent = 0;
  for (const d of active) {
    const uid = d.ref.parent.parent!.id;
    try {
      const n = await remindUser(db, messaging, uid, d.data(), now);
      sent += n;
    } catch (e) {
      console.error(`Avviso entrata non riuscito per ${uid}`, e);
    }
  }
  return { users: active.length, sent };
}
