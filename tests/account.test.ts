import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { initializeApp, deleteApp } from '../functions/node_modules/firebase-admin/lib/app/index.js';
import { getFirestore } from '../functions/node_modules/firebase-admin/lib/firestore/index.js';
import { deleteUserData } from '../functions/src/account';

process.env.FIRESTORE_EMULATOR_HOST ??= '127.0.0.1:8080';
const app = initializeApp({ projectId: 'demo-agendly' }, 'account-test');
const db = getFirestore(app);

beforeEach(async () => {
  await fetch('http://127.0.0.1:8080/emulator/v1/projects/demo-agendly/databases/(default)/documents', { method: 'DELETE' });
});
afterAll(() => deleteApp(app));

describe('eliminazione account', () => {
  it('cancella profilo, impegni personali, lista e token', async () => {
    await db.doc('users/marco').set({ displayName: 'Marco' });
    await db.doc('users/marco/items/a').set({ title: 'Dentista' });
    await db.doc('users/marco/lista/l').set({ text: 'Latte' });
    await db.doc('users/marco/fcmTokens/t').set({ token: 't' });
    await db.doc('users/altro/items/b').set({ title: 'Non toccare' });

    await deleteUserData(db, 'marco');

    expect((await db.doc('users/marco').get()).exists).toBe(false);
    expect((await db.collection('users/marco/items').get()).size).toBe(0);
    expect((await db.collection('users/marco/lista').get()).size).toBe(0);
    expect((await db.collection('users/marco/fcmTokens').get()).size).toBe(0);
    expect((await db.doc('users/altro/items/b').get()).exists).toBe(true);
  });

  it('elimina lo spazio se era l’unico membro', async () => {
    await db.doc('agendas/solo').set({ name: 'Solo', ownerId: 'marco', members: ['marco'], memberNames: { marco: 'Marco' }, inviteCode: 'codice-solo-1234567' });
    await db.doc('agendas/solo/items/x').set({ title: 'X' });
    await db.doc('agendaInvites/codice-solo-1234567').set({ agendaId: 'solo' });

    const res = await deleteUserData(db, 'marco');

    expect(res.agendasDeleted).toBe(1);
    expect((await db.doc('agendas/solo').get()).exists).toBe(false);
    expect((await db.collection('agendas/solo/items').get()).size).toBe(0);
    expect((await db.doc('agendaInvites/codice-solo-1234567').get()).exists).toBe(false);
  });

  it('passa la Casa a un altro familiare se il fondatore se ne va', async () => {
    await db.doc('agendas/casa').set({ name: 'Famiglia', ownerId: 'marco', members: ['marco', 'matilde'], memberNames: { marco: 'Marco', matilde: 'Matilde' }, inviteCode: 'c' });
    await db.doc('agendas/casa/items/x').set({ title: 'Cena' });

    await deleteUserData(db, 'marco');

    const a = (await db.doc('agendas/casa').get()).data()!;
    expect(a.ownerId).toBe('matilde');
    expect(a.members).toEqual(['matilde']);
    expect(a.memberNames).toEqual({ matilde: 'Matilde' });
    expect((await db.doc('agendas/casa/items/x').get()).exists).toBe(true);
  });

  it('nel Lavoro passa la proprietà a un titolare e toglie il dipendente dagli impegni', async () => {
    await db.doc('agendas/ditta').set({
      name: 'Ditta', kind: 'lavoro', ownerId: 'tito', admins: ['tito', 'dino'], members: ['tito', 'dino', 'fede'],
      memberNames: { tito: 'Tito', dino: 'Dino', fede: 'Fede' }, inviteCode: 'c',
    });
    await db.doc('agendas/ditta/items/solo-fede').set({ title: 'A', assignees: ['fede'] });
    await db.doc('agendas/ditta/items/condiviso').set({ title: 'B', assignees: ['fede', 'dino'] });

    await deleteUserData(db, 'fede');
    let a = (await db.doc('agendas/ditta').get()).data()!;
    expect(a.members).toEqual(['tito', 'dino']);
    expect((await db.doc('agendas/ditta/items/solo-fede').get()).exists).toBe(false);
    expect((await db.doc('agendas/ditta/items/condiviso').get()).data()!.assignees).toEqual(['dino']);

    await deleteUserData(db, 'tito');
    a = (await db.doc('agendas/ditta').get()).data()!;
    expect(a.ownerId).toBe('dino');
    expect(a.admins).toEqual(['dino']);
    expect(a.members).toEqual(['dino']);
  });
});
