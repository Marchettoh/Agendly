import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getMessaging } from 'firebase-admin/messaging';
import { getAuth } from 'firebase-admin/auth';
import { HttpsError, onCall, onRequest } from 'firebase-functions/v2/https';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { onDocumentCreated, onDocumentDeleted, onDocumentUpdated } from 'firebase-functions/v2/firestore';
import { logger } from 'firebase-functions';
import { processDueReminders } from './reminders';
import { notifyNewItem, type NewItemData } from './newItems';
import { deleteUserData } from './account';
import { calendarForToken, rotateFeedToken } from './feed';
import { handleTacca, setTaccaLink } from './tacca';
import { remindMissingClockIns } from './presenze';
import { parseClientError } from './clientErrors';
import { deleteComments, notifyItemChanged, notifyItemDeleted, notifyNewComment, type CommentData, type SharedItem } from './changes';

initializeApp();

/** Ogni minuto invia le notifiche push dei promemoria in scadenza. */
export const sendDueReminders = onSchedule(
  { schedule: 'every 1 minutes', timeZone: 'Europe/Rome', region: 'europe-west1', memory: '256MiB', timeoutSeconds: 120, retryCount: 0 },
  async () => {
    const result = await processDueReminders(getFirestore(), getMessaging());
    if (result.processed) logger.info('Promemoria elaborati', result);
  },
);

/** Turno iniziato e nessuna entrata segnata: avviso a chi lavora e alla famiglia con cui condivide le ore. */
export const remindClockIn = onSchedule(
  { schedule: 'every 5 minutes', timeZone: 'Europe/Rome', region: 'europe-west1', memory: '256MiB', timeoutSeconds: 120, retryCount: 0 },
  async () => {
    const result = await remindMissingClockIns(getFirestore(), getMessaging());
    if (result.sent) logger.info('Avvisi entrata inviati', result);
  },
);

/**
 * Nuovo impegno in un'agenda condivisa: avviso urgente immediato a tutti gli altri membri che possono vederlo.
 * Regione europe-west8 (Milano), la stessa del database Firestore: i trigger devono stare nella sua regione.
 */
export const notifyMembersOnNewItem = onDocumentCreated(
  { document: 'agendas/{agendaId}/items/{itemId}', region: 'europe-west8', memory: '256MiB', timeoutSeconds: 60 },
  async (event) => {
    if (!event.data) return;
    const { agendaId, itemId } = event.params;
    const report = await notifyNewItem(getFirestore(), getMessaging(), agendaId, itemId, event.data.data() as NewItemData);
    if (report) logger.info('Avviso nuovo impegno', { agendaId, itemId, ...report });
  },
);

/** Impegno condiviso modificato (o una sua occorrenza annullata): avviso agli altri membri che lo vedono. */
export const notifyMembersOnItemChange = onDocumentUpdated(
  { document: 'agendas/{agendaId}/items/{itemId}', region: 'europe-west8', memory: '256MiB', timeoutSeconds: 60 },
  async (event) => {
    const { agendaId, itemId } = event.params;
    const before = event.data?.before.data() as SharedItem | undefined;
    const after = event.data?.after.data() as SharedItem | undefined;
    const report = await notifyItemChanged(getFirestore(), getMessaging(), agendaId, itemId, before, after);
    if (report) logger.info('Avviso modifica impegno', { agendaId, itemId, ...report });
  },
);

/** Impegno condiviso eliminato: avviso agli altri membri e pulizia dei commenti. */
export const notifyMembersOnItemDelete = onDocumentDeleted(
  { document: 'agendas/{agendaId}/items/{itemId}', region: 'europe-west8', memory: '256MiB', timeoutSeconds: 120 },
  async (event) => {
    const { agendaId, itemId } = event.params;
    const db = getFirestore();
    const report = await notifyItemDeleted(db, getMessaging(), agendaId, itemId, event.data?.data() as SharedItem | undefined);
    if (report) logger.info('Avviso impegno eliminato', { agendaId, itemId, ...report });
    await deleteComments(db, agendaId, itemId);
  },
);

/** Nuovo commento su un impegno condiviso. */
export const notifyMembersOnComment = onDocumentCreated(
  { document: 'agendas/{agendaId}/items/{itemId}/commenti/{commentId}', region: 'europe-west8', memory: '256MiB', timeoutSeconds: 60 },
  async (event) => {
    if (!event.data) return;
    const { agendaId, itemId } = event.params;
    const report = await notifyNewComment(getFirestore(), getMessaging(), agendaId, itemId, event.data.data() as CommentData);
    if (report) logger.info('Avviso commento', { agendaId, itemId, ...report });
  },
);

/**
 * Elimina l'account dell'utente che chiama e tutti i suoi dati (art. 17 GDPR).
 * Richiede un accesso recente (meno di 10 minuti): l'app chiede di nuovo la password o Google.
 */
export const deleteAccount = onCall({ region: 'europe-west8', memory: '256MiB', timeoutSeconds: 300 }, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'Accedi per eliminare l’account.');
  const authTime = Number(request.auth?.token.auth_time ?? 0) * 1000;
  if (Date.now() - authTime > 10 * 60_000) {
    throw new HttpsError('failed-precondition', 'Per sicurezza conferma di nuovo la tua identità e riprova.');
  }
  const result = await deleteUserData(getFirestore(), uid);
  await getAuth().deleteUser(uid);
  logger.info('Account eliminato', { uid, ...result });
  return { ok: true };
});

/**
 * Feed iCal: https://<sito>/feed/<token>.ics (rewrite di Hosting). Nessun login: il token segreto è la chiave.
 */
export const calendarFeed = onRequest({ region: 'europe-west8', memory: '256MiB', timeoutSeconds: 60, maxInstances: 10, invoker: 'public' }, async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.status(405).send('Metodo non consentito');
    return;
  }
  const raw = String(req.query.t ?? req.path.split('/').pop() ?? '');
  const token = raw.replace(/\.ics$/, '');
  const ics = await calendarForToken(getFirestore(), token);
  if (!ics) {
    res.status(404).set('Cache-Control', 'no-store').send('Calendario non trovato: genera un nuovo link dalle impostazioni di Agendly.');
    return;
  }
  res
    .status(200)
    .set('Content-Type', 'text/calendar; charset=utf-8')
    .set('Content-Disposition', 'inline; filename="agendly.ics"')
    .set('Cache-Control', 'private, max-age=900')
    .set('X-Robots-Tag', 'noindex')
    .send(ics);
});

/** Crea (o rinnova, revocando il precedente) l'indirizzo del feed iCal; enable=false lo disattiva. */
export const rotateCalendarFeed = onCall({ region: 'europe-west8', memory: '256MiB' }, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'Accedi per collegare il calendario.');
  const token = await rotateFeedToken(getFirestore(), uid, request.data?.enable !== false);
  return { token };
});

/**
 * Segnalazioni di errore dall'app (/api/errori, rewrite di Hosting). Finiscono nei log come errori
 * con lo stack: Google Cloud Error Reporting li raggruppa e può mandare un'email al primo caso.
 */
export const clientErrors = onRequest({ region: 'europe-west8', memory: '256MiB', timeoutSeconds: 10, maxInstances: 3, invoker: 'public' }, (req, res) => {
  if (req.method !== 'POST') {
    res.status(405).end();
    return;
  }
  const report = parseClientError(req.body, req.get('origin'));
  if (report) logger.error(report.stack || report.message, { client: report });
  res.status(204).end();
});

/** Tacca (dieta e palestra): crea il codice di collegamento o, con enable=false, scollega. */
export const linkTacca = onCall({ region: 'europe-west8', memory: '256MiB' }, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'Accedi per collegare Tacca.');
  const agendaId = typeof request.data?.agendaId === 'string' && /^[\w-]{1,64}$/.test(request.data.agendaId) ? request.data.agendaId : null;
  return { token: await setTaccaLink(getFirestore(), uid, request.data?.enable !== false, agendaId) };
});

/** Tacca, da server a server (/api/tacca, rewrite di Hosting). La chiave è il codice segreto dell'utente. */
export const taccaSync = onRequest({ region: 'europe-west8', memory: '256MiB', timeoutSeconds: 30, maxInstances: 5, invoker: 'public' }, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.status(405).end();
    return;
  }
  const out = await handleTacca(getFirestore(), req.body);
  res.status(out.status).json(out.body);
});
