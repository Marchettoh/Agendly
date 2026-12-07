import { randomBytes } from 'node:crypto';
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import { buildCalendar, type IcsItem } from './shared/ics';
import type { Frequency } from './shared/recurrence';

/**
 * Feed iCal personale: un indirizzo segreto (webcal://…/feed/<token>.ics) che Google Calendar,
 * Apple Calendario e Outlook leggono periodicamente. Contiene gli impegni personali e quelli
 * degli spazi condivisi che l'utente può vedere, con le stesse regole di privacy dell'app.
 * Il token sta in feedTokens/{token}: lo crea e lo revoca solo il server.
 */

const HISTORY_DAYS = 90;

export function newFeedToken(): string {
  return randomBytes(24).toString('base64url');
}

interface AgendaDoc {
  name?: string;
  kind?: string;
  members?: string[];
  admins?: string[];
}

type Doc = Record<string, unknown> & { date: string; recurrence?: Frequency; updatedAt?: { toDate(): Date } };

function toIcs(id: string, d: Doc, space: string | null): IcsItem {
  return {
    id,
    title: String(d.title ?? ''),
    description: (d.description as string) ?? '',
    date: d.date,
    time: (d.time as string | null) ?? null,
    timezone: (d.timezone as string) || 'Europe/Rome',
    recurrence: d.recurrence ?? 'none',
    status: String(d.status ?? 'da_fare'),
    endDate: (d.endDate as string | null) ?? null,
    endTime: (d.endTime as string | null) ?? null,
    updatedAt: d.updatedAt?.toDate?.() ?? null,
    anchorDate: d.anchorDate as string | undefined,
    repeatEvery: (d.repeatEvery as number | null) ?? null,
    repeatDays: (d.repeatDays as number[] | null) ?? null,
    repeatUntil: (d.repeatUntil as string | null) ?? null,
    skipDates: (d.skipDates as string[]) ?? [],
    space,
  };
}

function cutoff(now: Date): string {
  return new Date(now.getTime() - HISTORY_DAYS * 86_400_000).toISOString().slice(0, 10);
}

/** Impegni che l'utente vede: personali + Casa (tutti) + Lavoro (tutti se titolare, altrimenti suoi e del team). */
export async function feedItemsFor(db: Firestore, uid: string, now = new Date()): Promise<IcsItem[]> {
  const from = cutoff(now);
  const keep = (d: Doc) => (d.recurrence ?? 'none') !== 'none' || ((d.endDate as string | null) ?? d.date) >= from;
  const out = new Map<string, IcsItem>();

  const personal = await db.collection('users').doc(uid).collection('items').get();
  for (const s of personal.docs) if (keep(s.data() as Doc)) out.set(s.id, toIcs(s.id, s.data() as Doc, null));

  const agendas = await db.collection('agendas').where('members', 'array-contains', uid).get();
  for (const a of agendas.docs) {
    const agenda = a.data() as AgendaDoc;
    const col = a.ref.collection('items');
    let docs;
    if (agenda.kind !== 'lavoro' || (agenda.admins ?? []).includes(uid)) docs = (await col.get()).docs;
    else {
      const [mine, team] = await Promise.all([col.where('assignees', 'array-contains', uid).get(), col.where('visibility', '==', 'team').get()]);
      docs = [...mine.docs, ...team.docs];
    }
    for (const s of docs) if (keep(s.data() as Doc)) out.set(s.id, toIcs(s.id, s.data() as Doc, agenda.name ?? null));
  }
  return [...out.values()];
}

export async function calendarForToken(db: Firestore, token: string, now = new Date()): Promise<string | null> {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
  const snap = await db.collection('feedTokens').doc(token).get();
  const uid = snap.exists ? (snap.data()?.uid as string | undefined) : undefined;
  if (!uid) return null;
  const items = await feedItemsFor(db, uid, now);
  await snap.ref.update({ lastReadAt: FieldValue.serverTimestamp() }).catch(() => undefined);
  return buildCalendar(items, 'Agendly', undefined, ['REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H']);
}

/** Revoca gli indirizzi esistenti e, se richiesto, ne crea uno nuovo. Restituisce il token o null. */
export async function rotateFeedToken(db: Firestore, uid: string, enable: boolean): Promise<string | null> {
  const old = await db.collection('feedTokens').where('uid', '==', uid).get();
  const batch = db.batch();
  old.docs.forEach((d) => batch.delete(d.ref));
  let token: string | null = null;
  if (enable) {
    token = newFeedToken();
    batch.set(db.collection('feedTokens').doc(token), { uid, createdAt: FieldValue.serverTimestamp() });
  }
  await batch.commit();
  return token;
}
