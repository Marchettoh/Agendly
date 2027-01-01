import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { initializeApp, deleteApp } from '../functions/node_modules/firebase-admin/lib/app/index.js';
import { getFirestore, Timestamp } from '../functions/node_modules/firebase-admin/lib/firestore/index.js';
import { remindMissingClockIns } from '../functions/src/presenze';

process.env.FIRESTORE_EMULATOR_HOST ??= '127.0.0.1:8080';
const app = initializeApp({ projectId: 'demo-agendly' }, 'presenze-test');
const db = getFirestore(app);
const ts = (iso: string) => Timestamp.fromDate(new Date(iso));
const START = '2027-01-04T07:00:00Z'; // 08:00 a Roma
const LATE = new Date('2027-01-04T07:12:00Z');

const shift = (over: Record<string, unknown> = {}) => ({ title: 'Turno', date: '2027-01-04', time: '08:00', startAt: ts(START), status: 'da_fare', sourceUid: 'turno:MARCO:2027-01-04:08:00-16:00:rhio', ...over });
const run = async (now = LATE) => {
  const send = vi.fn(async ({ tokens }: { tokens: string[] }) => ({ successCount: tokens.length, responses: tokens.map(() => ({ success: true })) }));
  await remindMissingClockIns(db, { sendEachForMulticast: send } as never, now);
  return send.mock.calls.map((c) => (c[0] as unknown as { data: Record<string, string> }).data);
};

beforeEach(async () => {
  await fetch('http://127.0.0.1:8080/emulator/v1/projects/demo-agendly/databases/(default)/documents', { method: 'DELETE' });
  await db.doc('agendas/fam').set({ name: 'Family', kind: 'casa', ownerId: 'marco', members: ['marco', 'lia'], memberNames: { marco: 'Marco', lia: 'Lia' } });
  await db.doc('users/marco/ore/impostazioni').set({ enabled: true, agendaId: 'fam', dayMinutes: 480, monthMinutes: 9600, timezone: 'Europe/Rome' });
  for (const u of ['marco', 'lia', 'eve']) await db.doc(`users/${u}/fcmTokens/t-${u}`).set({ token: `t-${u}` });
  await db.doc('users/marco/items/s1').set(shift());
});
afterAll(() => deleteApp(app));

describe('avviso entrata dimenticata', () => {
  it('avvisa chi lavora e la famiglia, una volta sola', async () => {
    const calls = await run();
    expect(calls.map((d) => d.uid).sort()).toEqual(['lia', 'marco']);
    expect(calls.find((d) => d.uid === 'marco')!.title).toBe('Hai segnato l’entrata?');
    expect(calls.find((d) => d.uid === 'lia')).toMatchObject({ title: 'Marco: manca l’entrata', body: expect.stringContaining('08:00') });
    expect(await run(new Date('2027-01-04T07:17:00Z'))).toEqual([]);
  });

  it('non prima di 10 minuti né dopo un’ora', async () => {
    expect(await run(new Date('2027-01-04T07:09:00Z'))).toEqual([]);
    expect(await run(new Date('2027-01-04T08:05:00Z'))).toEqual([]);
  });

  it('niente avviso se l’entrata è segnata, anche in anticipo o già conclusa', async () => {
    await db.doc('users/marco/timbrature/aperta').set({ date: '2027-01-04', start: ts('2027-01-04T06:50:00Z'), end: null });
    expect(await run()).toEqual([]);
    await db.doc('users/marco/timbrature/aperta').delete();
    await db.doc('users/marco/timbrature/x').set({ date: '2027-01-04', start: ts('2027-01-04T06:55:00Z'), end: ts('2027-01-04T07:05:00Z') });
    expect(await run()).toEqual([]);
  });

  it('un turno precedente concluso o un’uscita dimenticata non valgono come entrata', async () => {
    await db.doc('users/marco/timbrature/x').set({ date: '2027-01-04', start: ts('2027-01-04T02:00:00Z'), end: ts('2027-01-04T05:00:00Z') });
    await db.doc('users/marco/timbrature/aperta').set({ date: '2027-01-03', start: ts('2027-01-03T07:00:00Z'), end: null });
    expect(await run()).toHaveLength(2);
  });

  it('solo i propri turni, e solo i turni', async () => {
    await db.doc('users/marco/items/s1').delete();
    await db.doc('users/marco/items/altro').set(shift({ sourceUid: 'evento@google' }));
    await db.doc('agendas/fam/items/lia').set(shift({ createdBy: 'lia' }));
    expect(await run()).toEqual([]);
    await db.doc('agendas/fam/items/mio').set(shift({ createdBy: 'marco' }));
    expect(await run()).toHaveLength(2);
  });

  it('presenze spente: nessun avviso; non condivise: solo chi lavora', async () => {
    await db.doc('users/marco/ore/impostazioni').update({ enabled: false });
    expect(await run()).toEqual([]);
    await db.doc('users/marco/ore/impostazioni').update({ enabled: true, agendaId: null });
    expect((await run()).map((d) => d.uid)).toEqual(['marco']);
  });
});
