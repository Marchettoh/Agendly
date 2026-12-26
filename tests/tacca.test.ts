import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { initializeApp, deleteApp } from '../functions/node_modules/firebase-admin/lib/app/index.js';
import { getFirestore } from '../functions/node_modules/firebase-admin/lib/firestore/index.js';
import { handleTacca, parsePayload, setTaccaLink } from '../functions/src/tacca';
import { deleteUserData } from '../functions/src/account';

process.env.FIRESTORE_EMULATOR_HOST ??= '127.0.0.1:8080';
const app = initializeApp({ projectId: 'demo-agendly' }, 'tacca-test');
const db = getFirestore(app);
const now = new Date('2027-01-10T08:00:00Z');
const wo = (date: string, more = {}) => ({ date, time: '18:30', title: 'Allenamento: Push', text: 'Panca 3 × 8-12', done: false, ...more });
const spesa = (ticks = {}, text = 'Riso, 300 g') => ({ week: '2027-01-04', items: [{ id: 'riso', text }, { id: 'pollo', text: 'Petto di pollo, 600 g' }], ticks });
const send = async (token: string, workouts: unknown[], s: unknown = null) => (await handleTacca(db, { token, workouts, spesa: s }, now)).body.done;

beforeEach(async () => {
  await fetch('http://127.0.0.1:8080/emulator/v1/projects/demo-agendly/databases/(default)/documents', { method: 'DELETE' });
  await db.doc('users/marta').set({ displayName: 'Marta', timezone: 'Europe/Rome' });
});
afterAll(() => deleteApp(app));

describe('collegamento con Tacca', () => {
  it('codice sbagliato o scollegato: 401; il codice non resta in chiaro', async () => {
    expect((await handleTacca(db, { token: 'x'.repeat(32), ping: true })).status).toBe(401);
    expect((await handleTacca(db, null)).status).toBe(401);
    const t = (await setTaccaLink(db, 'marta', true, null))!;
    expect((await handleTacca(db, { token: t, ping: true })).body).toEqual({ name: 'Marta' });
    const links = await db.collection('taccaLinks').get();
    expect(JSON.stringify(links.docs.map((d) => [d.id, d.data()]))).not.toContain(t);
    const t2 = (await setTaccaLink(db, 'marta', true, null))!;
    expect((await handleTacca(db, { token: t, ping: true })).status).toBe(401);
    expect((await handleTacca(db, { token: t2, ping: true })).status).toBe(200);
  });

  it('allenamenti: crea, aggiorna, completa, rispetta modifiche ed eliminazioni fatte in Agendly', async () => {
    const t = (await setTaccaLink(db, 'marta', true, null))!;
    const col = db.collection('users/marta/items');
    await send(t, [wo('2027-01-11'), wo('2027-01-12'), wo('2027-01-13')]);
    const a = (await col.doc('tacca-2027-01-11').get()).data()!;
    expect(a).toMatchObject({ title: 'Allenamento: Push', time: '18:30', category: 'salute', status: 'da_fare', reminderMinutes: 60 });
    expect(a.startAt.toDate().toISOString()).toBe('2027-01-11T17:30:00.000Z');
    expect(a.remindAt.toDate().toISOString()).toBe('2027-01-11T16:30:00.000Z');

    await col.doc('tacca-2027-01-11').update({ time: '20:00' });
    await col.doc('tacca-2027-01-12').delete();
    await send(t, [wo('2027-01-11'), wo('2027-01-12')]);
    expect((await col.doc('tacca-2027-01-11').get()).get('time')).toBe('20:00');
    expect((await col.doc('tacca-2027-01-12').get()).exists).toBe(false);
    expect((await col.doc('tacca-2027-01-13').get()).exists).toBe(false); // uscito dal piano

    await send(t, [wo('2027-01-11', { done: true }), wo('2027-01-12', { title: 'Allenamento: Pull' })]);
    expect((await col.doc('tacca-2027-01-11').get()).data()).toMatchObject({ status: 'completato', time: '20:00', remindAt: null });
    expect((await col.doc('tacca-2027-01-12').get()).get('title')).toBe('Allenamento: Pull');
  });

  it('spesa in Casa: spunte nei due sensi, voci tolte valgono come prese, nuova settimana pulita', async () => {
    await db.doc('agendas/casa').set({ kind: 'casa', members: ['marta', 'leo'] });
    const t = (await setTaccaLink(db, 'marta', true, 'casa'))!;
    const col = db.collection('agendas/casa/lista');
    await col.doc('mia').set({ text: 'Latte', list: 'spesa', done: false });
    expect(await send(t, [], spesa())).toEqual({ riso: false, pollo: false });
    await col.doc('tacca-2027-01-04-riso').update({ done: true, doneBy: 'leo' });
    expect(await send(t, [], spesa())).toEqual({ riso: true, pollo: false });
    expect(await send(t, [], spesa({ pollo: true }, 'Riso, 400 g'))).toEqual({ riso: true, pollo: true });
    expect((await col.doc('tacca-2027-01-04-riso').get()).data()).toMatchObject({ text: 'Riso, 400 g', doneBy: 'leo' });
    await col.doc('tacca-2027-01-04-riso').delete();
    expect(await send(t, [], spesa())).toEqual({ riso: true, pollo: true });
    expect(await send(t, [], spesa({ riso: false }))).toEqual({ riso: false, pollo: true });
    await send(t, [], { week: '2027-01-11', items: [{ id: 'uova', text: '6 uova' }], ticks: {} });
    expect((await col.get()).docs.map((d) => d.id).sort()).toEqual(['mia', 'tacca-2027-01-11-uova']);
    expect((await db.collection('users/marta/lista').get()).size).toBe(0);
  });

  it('chi esce dalla Casa torna alla lista personale; scollegare toglie solo le voci di Tacca', async () => {
    await db.doc('agendas/casa').set({ kind: 'casa', members: ['leo'] });
    const t = (await setTaccaLink(db, 'marta', true, 'casa'))!;
    await db.doc('users/marta/items/mio').set({ title: 'Dentista' });
    await send(t, [wo('2027-01-11')], spesa());
    expect((await db.collection('agendas/casa/lista').get()).size).toBe(0);
    expect((await db.collection('users/marta/lista').get()).size).toBe(2);
    expect((await handleTacca(db, { token: t, unlink: true }, now)).status).toBe(200);
    expect((await db.collection('users/marta/lista').get()).size).toBe(0);
    expect((await db.collection('users/marta/items').get()).docs.map((d) => d.id)).toEqual(['mio']);
    expect((await handleTacca(db, { token: t, ping: true })).status).toBe(401);
  });

  it('dati non validi: 400 e nessuna scrittura; eliminando l’account il codice smette di valere', async () => {
    for (const w of [[{ date: '../x', time: null, title: 'a' }], [wo('2027-01-11', { time: '25:00' })], [wo('2027-01-11', { title: ' ' })], 'x']) expect(parsePayload({ workouts: w })).toBeNull();
    expect(parsePayload({ workouts: [], spesa: { week: '2027-01-04', items: [{ id: 'a/b', text: 'x' }] } })).toBeNull();
    const t = (await setTaccaLink(db, 'marta', true, null))!;
    expect((await handleTacca(db, { token: t, workouts: 'no' })).status).toBe(400);
    await deleteUserData(db, 'marta');
    expect((await handleTacca(db, { token: t, ping: true })).status).toBe(401);
  });
});
