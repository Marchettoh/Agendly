import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getMessaging } from 'firebase-admin/messaging';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { onDocumentCreated } from 'firebase-functions/v2/firestore';
import { logger } from 'firebase-functions';
import { processDueReminders } from './reminders';
import { notifyExternalPersonalItem, notifyNewItem, type NewItemData } from './newItems';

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

/** Impegno aggiunto all'agenda personale da un'app esterna collegata (es. Frame Lab): avviso sul telefono del proprietario. */
export const notifyOwnerOnExternalItem = onDocumentCreated(
  { document: 'users/{uid}/items/{itemId}', region: 'europe-west8', memory: '256MiB', timeoutSeconds: 60 },
  async (event) => {
    if (!event.data) return;
    const { uid, itemId } = event.params;
    const report = await notifyExternalPersonalItem(getFirestore(), getMessaging(), uid, itemId, event.data.data() as NewItemData);
    if (report) logger.info('Avviso impegno da app esterna', { uid, itemId, ...report });
  },
);
