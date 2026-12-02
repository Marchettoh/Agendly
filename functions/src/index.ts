import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getMessaging } from 'firebase-admin/messaging';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { onDocumentCreated, onDocumentWritten } from 'firebase-functions/v2/firestore';
import { logger } from 'firebase-functions';
import { processDueReminders } from './reminders';
import { notifyNewItem, type NewItemData } from './newItems';
import { rebuildShare, syncMembership, syncWorkItem, type SpaceData, type WorkItemData } from './familyShare';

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

// Lavoro condiviso con la famiglia (spento per default, si attiva dalle Impostazioni).
// Stessa regione del database Firestore, come gli altri trigger. Non invia notifiche:
// i familiari vedono gli impegni di lavoro in agenda ma non ricevono avvisi.
const SHARE_TRIGGER = { region: 'europe-west8', memory: '256MiB', timeoutSeconds: 120 } as const;

/** Un impegno di lavoro cambia: aggiorna la copia vista dalla famiglia dei suoi assegnatari. */
export const shareWorkItemWithFamily = onDocumentWritten(
  { ...SHARE_TRIGGER, document: 'agendas/{agendaId}/items/{itemId}' },
  async (event) => {
    const before = event.data?.before.exists ? (event.data.before.data() as WorkItemData) : undefined;
    const after = event.data?.after.exists ? (event.data.after.data() as WorkItemData) : undefined;
    await syncWorkItem(getFirestore(), event.params.agendaId, event.params.itemId, before, after);
  },
);

/** L'utente attiva o spegne la condivisione, o cambia nome: ricostruisce ciò che vede la famiglia. */
export const shareWorkOnProfileChange = onDocumentWritten({ ...SHARE_TRIGGER, document: 'users/{uid}' }, async (event) => {
  const before = event.data?.before.data();
  const after = event.data?.after.data();
  const flag = (d: typeof before) => d?.shareWorkWithFamily === true;
  if (flag(before) === flag(after) && (!flag(after) || before?.displayName === after?.displayName)) return;
  const res = await rebuildShare(getFirestore(), event.params.uid);
  logger.info('Lavoro condiviso con la famiglia', { uid: event.params.uid, ...res });
});

/** Qualcuno entra o esce da un'agenda: aggiorna chi vede il lavoro di chi. */
export const shareWorkOnMembershipChange = onDocumentWritten({ ...SHARE_TRIGGER, document: 'agendas/{agendaId}' }, async (event) => {
  const before = event.data?.before.exists ? (event.data.before.data() as SpaceData) : undefined;
  const after = event.data?.after.exists ? (event.data.after.data() as SpaceData) : undefined;
  await syncMembership(getFirestore(), before, after);
});
