import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getMessaging } from 'firebase-admin/messaging';
import { getAuth } from 'firebase-admin/auth';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { onDocumentCreated } from 'firebase-functions/v2/firestore';
import { logger } from 'firebase-functions';
import { processDueReminders } from './reminders';
import { notifyNewItem, type NewItemData } from './newItems';
import { deleteUserData } from './account';

initializeApp();

/** Ogni minuto invia le notifiche push dei promemoria in scadenza. */
export const sendDueReminders = onSchedule(
  { schedule: 'every 1 minutes', timeZone: 'Europe/Rome', region: 'europe-west1', memory: '256MiB', timeoutSeconds: 120, retryCount: 0 },
  async () => {
    const result = await processDueReminders(getFirestore(), getMessaging());
    if (result.processed) logger.info('Promemoria elaborati', result);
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
