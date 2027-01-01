import { createHash, randomBytes } from 'node:crypto';
import { fromZonedTime } from 'date-fns-tz';
import { FieldValue, Timestamp, type DocumentData, type DocumentReference, type Firestore, type UpdateData } from 'firebase-admin/firestore';

/**
 * Collegamento con Tacca (dieta e palestra di Frame Lab, https://tacca.framelabweb.it).
 *
 * L'utente crea un codice segreto da Impostazioni › Tacca. Il server di Tacca lo usa per portare qui
 * gli allenamenti dei prossimi giorni (agenda personale) e la lista della spesa (personale o di Casa),
 * e per leggere quali voci della spesa sono spuntate. Con il codice non si legge nient'altro.
 *
 * taccaLinks/{sha256(codice)}: { uid, agendaId, items: {data: impronta}, spesa: {id: impronta}, createdAt, lastSyncAt }
 * Il codice in chiaro non viene salvato. `items` e `spesa` ricordano cosa è stato scritto: così una voce
 * modificata o eliminata a mano in Agendly non viene ripristinata finché non cambia in Tacca.
 */

export interface TaccaWorkout {
  date: string;
  time: string | null;
  title: string;
  text: string;
  done: boolean;
}
export interface TaccaPayload {
  workouts: TaccaWorkout[];
  spesa: { week: string; items: { id: string; text: string }[]; ticks: Record<string, boolean> } | null;
}
interface Link {
  uid: string;
  agendaId: string | null;
  items?: Record<string, string>;
  spesa?: Record<string, string>;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const FOOD = /^[a-z]{1,20}$/;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Controlla forma e misure di quello che arriva da Tacca; null se non è valido. */
export function parsePayload(body: unknown): TaccaPayload | null {
  if (!obj(body) || !Array.isArray(body.workouts) || body.workouts.length > 40) return null;
  const workouts: TaccaWorkout[] = [];
  for (const w of body.workouts) {
    if (!obj(w) || typeof w.date !== 'string' || !DATE.test(w.date) || typeof w.title !== 'string' || !w.title.trim()) return null;
    if (w.time !== null && !(typeof w.time === 'string' && TIME.test(w.time))) return null;
    workouts.push({ date: w.date, time: w.time, title: w.title.trim().slice(0, 140), text: String(w.text ?? '').slice(0, 2000), done: w.done === true });
  }
  if (body.spesa === null || body.spesa === undefined) return { workouts, spesa: null };
  const s = body.spesa;
  if (!obj(s) || typeof s.week !== 'string' || !DATE.test(s.week) || !Array.isArray(s.items) || s.items.length > 80) return null;
  const items: { id: string; text: string }[] = [];
  for (const i of s.items) {
    if (!obj(i) || typeof i.id !== 'string' || !FOOD.test(i.id) || typeof i.text !== 'string' || !i.text.trim()) return null;
    items.push({ id: i.id, text: i.text.trim().slice(0, 140) });
  }
  const ticks: Record<string, boolean> = {};
  if (obj(s.ticks)) for (const [k, v] of Object.entries(s.ticks)) if (FOOD.test(k) && typeof v === 'boolean') ticks[k] = v;
  return { workouts, spesa: { week: s.week, items, ticks } };
}

async function linkOf(db: Firestore, token: unknown) {
  if (typeof token !== 'string' || !/^[\w-]{20,80}$/.test(token)) return null;
  const snap = await db.collection('taccaLinks').doc(sha(token)).get();
  return snap.exists ? { ref: snap.ref, link: snap.data() as Link } : null;
}

/** La lista di Casa scelta, se l'utente ne fa ancora parte; altrimenti la sua lista personale. */
async function listaOf(db: Firestore, link: Link) {
  if (link.agendaId) {
    const a = await db.collection('agendas').doc(link.agendaId).get();
    if (a.exists && a.get('kind') !== 'lavoro' && ((a.get('members') as string[]) ?? []).includes(link.uid)) return a.ref.collection('lista');
  }
  return db.collection('users').doc(link.uid).collection('lista');
}

function workoutFields(w: TaccaWorkout, timezone: string, now: Date) {
  const startAt = fromZonedTime(`${w.date}T${w.time ?? '00:00'}:00`, timezone);
  const remindAt = w.time && !w.done ? new Date(startAt.getTime() - 3_600_000) : null;
  const due = remindAt && remindAt > now ? remindAt : null;
  return {
    type: 'evento',
    title: w.title,
    description: w.text,
    date: w.date,
    time: w.time,
    endDate: null,
    endTime: null,
    endAt: null,
    timezone,
    startAt: Timestamp.fromDate(startAt),
    category: 'salute',
    priority: 'media',
    reminderMinutes: w.time ? 60 : null,
    extraReminders: [],
    remindAt: due ? Timestamp.fromDate(due) : null,
    remindOffset: due ? 60 : null,
    recurrence: 'none',
    repeatEvery: 1,
    repeatDays: null,
    repeatUntil: null,
    anchorDate: w.date,
    sourceUid: `tacca-${w.date}`,
    updatedAt: FieldValue.serverTimestamp(),
  };
}

export async function syncTacca(db: Firestore, ref: DocumentReference, link: Link, data: TaccaPayload, now = new Date()): Promise<Record<string, boolean>> {
  const user = await db.collection('users').doc(link.uid).get();
  const timezone = (user.get('timezone') as string) || 'Europe/Rome';
  const name = String(user.get('displayName') ?? '').slice(0, 80);
  const yesterday = new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10);
  const old = new Date(now.getTime() - 40 * 86_400_000).toISOString().slice(0, 10);
  const batch = db.batch();

  // Allenamenti: sempre nell'agenda personale, mai in uno spazio condiviso.
  const itemsCol = db.collection('users').doc(link.uid).collection('items');
  const before = link.items ?? {};
  const items: Record<string, string> = Object.fromEntries(Object.entries(before).filter(([d]) => d >= old));
  const snaps = data.workouts.length ? await db.getAll(...data.workouts.map((w) => itemsCol.doc(`tacca-${w.date}`))) : [];
  data.workouts.forEach((w, i) => {
    const snap = snaps[i];
    const print = sha(JSON.stringify([w.title, w.text, w.time])).slice(0, 16);
    const same = before[w.date] === print;
    items[w.date] = print;
    if (!snap.exists) {
      if (same) return; // eliminato a mano in Agendly
      batch.set(snap.ref, {
        ...workoutFields(w, timezone, now),
        status: w.done ? 'completato' : 'da_fare',
        completedAt: w.done ? FieldValue.serverTimestamp() : null,
        createdAt: FieldValue.serverTimestamp(),
      });
      return;
    }
    const done = snap.get('status') === 'completato';
    const change: UpdateData<DocumentData> = same ? {} : workoutFields(w, timezone, now);
    if (w.done && !done) Object.assign(change, { status: 'completato', completedAt: FieldValue.serverTimestamp(), remindAt: null, remindOffset: null, updatedAt: FieldValue.serverTimestamp() });
    if (Object.keys(change).length) batch.update(snap.ref, change);
  });
  // Giorni futuri usciti dal piano
  const wanted = new Set(data.workouts.map((w) => w.date));
  for (const d of Object.keys(items)) {
    if (d <= yesterday || wanted.has(d)) continue;
    batch.delete(itemsCol.doc(`tacca-${d}`));
    delete items[d];
  }

  // Spesa: una voce per alimento, della sola settimana in corso.
  const done: Record<string, boolean> = {};
  let spesa = link.spesa ?? {};
  const lista = await listaOf(db, link);
  const next: Record<string, string> = {};
  if (data.spesa) {
    const { week, ticks } = data.spesa;
    const entries = data.spesa.items.length ? await db.getAll(...data.spesa.items.map((i) => lista.doc(`tacca-${week}-${i.id}`))) : [];
    data.spesa.items.forEach((i, n) => {
      const snap = entries[n];
      const tick = ticks[i.id];
      const known = spesa[snap.id];
      next[snap.id] = sha(i.text).slice(0, 16);
      const sign = (v: boolean) => ({ done: v, doneBy: v ? link.uid : null, doneByName: v ? name : null, doneAt: v ? FieldValue.serverTimestamp() : null });
      if (!snap.exists) {
        // Tolta a mano ("Togli spuntati"): vale come presa, a meno che in Tacca venga tolta la spunta.
        if (known && tick !== false) {
          done[i.id] = true;
          return;
        }
        done[i.id] = tick === true;
        batch.set(snap.ref, { text: i.text, list: 'spesa', date: null, createdBy: link.uid, createdByName: name, ...sign(done[i.id]), createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
        return;
      }
      const was = snap.get('done') === true;
      done[i.id] = tick ?? was;
      const change = { ...(known !== next[snap.id] ? { text: i.text } : {}), ...(done[i.id] !== was ? sign(done[i.id]) : {}) };
      if (Object.keys(change).length) batch.update(snap.ref, { ...change, updatedAt: FieldValue.serverTimestamp() });
    });
  }
  for (const id of Object.keys(spesa)) if (!(id in next)) batch.delete(lista.doc(id));
  spesa = next;

  batch.update(ref, { items, spesa, lastSyncAt: FieldValue.serverTimestamp() });
  await batch.commit();
  return done;
}

/** Toglie il collegamento, gli allenamenti da oggi in poi e la spesa arrivata da Tacca. */
async function removeLink(db: Firestore, ref: DocumentReference, link: Link, now = new Date()) {
  const today = now.toISOString().slice(0, 10);
  const batch = db.batch();
  const lista = await listaOf(db, link);
  const itemsCol = db.collection('users').doc(link.uid).collection('items');
  for (const d of Object.keys(link.items ?? {})) if (d >= today) batch.delete(itemsCol.doc(`tacca-${d}`));
  for (const id of Object.keys(link.spesa ?? {})) batch.delete(lista.doc(id));
  batch.delete(ref);
  await batch.commit();
}

/** Crea un nuovo codice (il precedente smette di valere) oppure, con enable=false, scollega Tacca. */
export async function setTaccaLink(db: Firestore, uid: string, enable: boolean, agendaId: string | null): Promise<string | null> {
  const old = await db.collection('taccaLinks').where('uid', '==', uid).get();
  for (const d of old.docs) await removeLink(db, d.ref, d.data() as Link);
  if (!enable) return null;
  const token = randomBytes(24).toString('base64url');
  await db.collection('taccaLinks').doc(sha(token)).set({ uid, agendaId, items: {}, spesa: {}, createdAt: FieldValue.serverTimestamp(), lastSyncAt: null });
  return token;
}

export async function handleTacca(db: Firestore, body: unknown, now = new Date()): Promise<{ status: number; body: Record<string, unknown> }> {
  const found = obj(body) ? await linkOf(db, body.token) : null;
  if (!found || !obj(body)) return { status: 401, body: { error: 'codice' } };
  if (body.ping === true) {
    const user = await db.collection('users').doc(found.link.uid).get();
    return { status: 200, body: { name: String(user.get('displayName') ?? '') } };
  }
  if (body.unlink === true) {
    await removeLink(db, found.ref, found.link, now);
    return { status: 200, body: { ok: true } };
  }
  const data = parsePayload(body);
  if (!data) return { status: 400, body: { error: 'formato' } };
  return { status: 200, body: { done: await syncTacca(db, found.ref, found.link, data, now) } };
}
