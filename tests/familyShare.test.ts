import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { initializeApp, deleteApp } from '../functions/node_modules/firebase-admin/lib/app/index.js';
import { getFirestore, Timestamp } from '../functions/node_modules/firebase-admin/lib/firestore/index.js';
import { isSharedWith, rebuildShare, sharedCopy, syncMembership, syncWorkItem } from '../functions/src/familyShare';

process.env.FIRESTORE_EMULATOR_HOST ??= '127.0.0.1:8080';
const app = initializeApp({ projectId: 'demo-agendly' }, 'family-share-test');
const db = getFirestore(app);

const work = (over: Record<string, unknown> = {}) => ({
  type: 'evento',
  title: 'Sopralluogo cantiere',
  description: 'Codice cliente 4471',
  date: '2026-12-03',
  time: '09:30',
  timezone: 'Europe/Rome',
  startAt: Timestamp.fromDate(new Date('2026-12-03T08:30:00Z')),
  priority: 'urgente',
  status: 'da_fare',
  recurrence: 'none',
  createdBy: 'tito',
  createdByName: 'Tito',
  assignees: ['marco'],
  visibility: 'assegnati',
  ...over,
});

const casa = { name: 'Casa', kind: 'casa', ownerId: 'marco', members: ['marco', 'anna'] };
const lavoro = { name: 'Officina', kind: 'lavoro', ownerId: 'tito', members: ['tito', 'marco'], admins: ['tito'] };
const shared = async (uid = 'marco') => (await db.collection(`familyShares/${uid}/lavoro`).get()).docs;

beforeEach(async () => {
  await fetch('http://127.0.0.1:8080/emulator/v1/projects/demo-agendly/databases/(default)/documents', { method: 'DELETE' });
  await db.doc('agendas/casa').set(casa);
  await db.doc('agendas/lavoro').set(lavoro);
});
afterAll(() => deleteApp(app));

describe('lavoro condiviso con la famiglia', () => {
  it('condivide solo gli impegni assegnati a sé e non riservati', () => {
    expect(isSharedWith(lavoro, work(), 'marco')).toBe(true);
    expect(isSharedWith(lavoro, work({ riservato: true }), 'marco')).toBe(false);
    expect(isSharedWith(lavoro, work({ assignees: ['tito'] }), 'marco')).toBe(false);
    expect(isSharedWith(casa, work(), 'marco')).toBe(false);
    expect(isSharedWith({ ...lavoro, members: ['tito'] }, work(), 'marco')).toBe(false);
  });

  it('la copia non contiene descrizione, priorità, colleghi né azienda', () => {
    const copy = sharedCopy('lavoro', work());
    expect(copy.title).toBe('Sopralluogo cantiere');
    for (const k of ['description', 'priority', 'assignees', 'createdBy', 'createdByName', 'visibility', 'reminderMinutes', 'remindAt']) expect(copy).not.toHaveProperty(k);
  });

  it('spento per default: nessuna copia', async () => {
    await db.doc('users/marco').set({ displayName: 'Marco' });
    await db.doc('agendas/lavoro/items/1').set(work());
    await syncWorkItem(db, 'lavoro', '1', undefined, work());
    expect(await shared()).toHaveLength(0);
    await rebuildShare(db, 'marco');
    expect((await db.doc('familyShares/marco').get()).exists).toBe(false);
  });

  it('acceso: copia gli impegni esistenti, segue modifiche e lo spegnimento cancella tutto', async () => {
    await db.doc('agendas/lavoro/items/1').set(work());
    await db.doc('agendas/lavoro/items/2').set(work({ riservato: true, title: 'Colloquio' }));
    await db.doc('users/marco').set({ displayName: 'Marco', shareWorkWithFamily: true });
    expect(await rebuildShare(db, 'marco')).toEqual({ viewers: 1, items: 1 });
    expect((await db.doc('familyShares/marco').get()).data()).toMatchObject({ viewers: ['anna'], name: 'Marco' });

    await syncWorkItem(db, 'lavoro', '3', undefined, work({ title: 'Consegna' }));
    expect((await shared()).map((d) => d.get('title')).sort()).toEqual(['Consegna', 'Sopralluogo cantiere']);
    // Diventa riservato → sparisce dalla famiglia.
    await syncWorkItem(db, 'lavoro', '3', work({ title: 'Consegna' }), work({ title: 'Consegna', riservato: true }));
    // Riassegnato a un collega → sparisce.
    await syncWorkItem(db, 'lavoro', '1', work(), work({ assignees: ['tito'] }));
    expect(await shared()).toHaveLength(0);

    await syncWorkItem(db, 'lavoro', '4', undefined, work());
    await db.doc('users/marco').set({ shareWorkWithFamily: false }, { merge: true });
    await rebuildShare(db, 'marco');
    expect(await shared()).toHaveLength(0);
    expect((await db.doc('familyShares/marco').get()).exists).toBe(false);
  });

  it('chi esce dalla famiglia smette di vedere; chi lascia l’azienda non condivide più quel lavoro', async () => {
    await db.doc('users/marco').set({ displayName: 'Marco', shareWorkWithFamily: true });
    await db.doc('agendas/lavoro/items/1').set(work());
    await rebuildShare(db, 'marco');

    const casaDopo = { ...casa, members: ['marco'] };
    await db.doc('agendas/casa').set(casaDopo);
    await syncMembership(db, casa, casaDopo);
    expect((await db.doc('familyShares/marco').get()).get('viewers')).toEqual([]);

    const lavoroDopo = { ...lavoro, members: ['tito'] };
    await db.doc('agendas/lavoro').set(lavoroDopo);
    await syncMembership(db, lavoro, lavoroDopo);
    expect(await shared()).toHaveLength(0);
  });
});
