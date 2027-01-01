import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, deleteDoc, doc, getDoc, getDocs, query, serverTimestamp, setDoc, Timestamp, updateDoc, where, writeBatch, type Firestore } from 'firebase/firestore';
import { formatDelta, formatMinutes, monthSummary, parseTurno, turnoMinutes, turnoProblem, type Turno } from '../src/lib/presenze';

let env: RulesTestEnvironment;
const at = (iso: string) => Timestamp.fromDate(new Date(iso));
const db = (uid: string) => env.authenticatedContext(uid).firestore() as unknown as Firestore;
const ore = (over: Record<string, unknown> = {}) => ({ enabled: true, agendaId: 'fam', dayMinutes: 480, monthMinutes: 9600, timezone: 'Europe/Rome', ...over });
const aperta = (by: string, over: Record<string, unknown> = {}) => ({
  date: '2027-01-04', start: at('2027-01-04T07:00:00Z'), end: null, startBy: by, startByName: by, endBy: null, endByName: null, updatedBy: by, createdAt: serverTimestamp(), ...over,
});
const chiuso = (by: string, over: Record<string, unknown> = {}) => aperta(by, { end: at('2027-01-04T15:00:00Z'), endBy: by, endByName: by, ...over });

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-agendly',
    firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 },
  });
});
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const d = ctx.firestore();
    // alice lavora, bob è in famiglia, carla è una collega titolare dello spazio Lavoro
    await setDoc(doc(d, 'agendas/fam'), { name: 'Famiglia', kind: 'casa', ownerId: 'alice', members: ['alice', 'bob'], memberNames: {}, inviteCode: 'x'.repeat(32) });
    await setDoc(doc(d, 'agendas/srl'), { name: 'Srl', kind: 'lavoro', ownerId: 'carla', members: ['alice', 'carla'], admins: ['carla'], memberNames: {}, inviteCode: 'y'.repeat(32) });
    await setDoc(doc(d, 'users/alice/ore/impostazioni'), ore());
  });
});
afterAll(() => env.cleanup());

const uscita = (d: Firestore, by: string, startBy: string, id: string) => {
  const b = writeBatch(d);
  b.set(doc(d, 'users/alice/timbrature', id), chiuso(by, { startBy }));
  b.delete(doc(d, 'users/alice/timbrature/aperta'));
  return b.commit();
};

describe('Presenze: regole', () => {
  it('il familiare legge e timbra al posto di chi lavora', async () => {
    const bob = db('bob');
    await assertSucceeds(getDoc(doc(bob, 'users/alice/ore/impostazioni')));
    await assertSucceeds(getDoc(doc(bob, 'users/alice/timbrature/aperta')));
    await assertSucceeds(setDoc(doc(bob, 'users/alice/timbrature/aperta'), aperta('bob')));
    await assertSucceeds(uscita(db('alice'), 'alice', 'bob', 't1'));
    await assertSucceeds(getDocs(query(collection(bob, 'users/alice/timbrature'), where('date', '>=', '2027-01-01'), where('date', '<=', '2027-01-31'))));
    await assertSucceeds(updateDoc(doc(bob, 'users/alice/timbrature/t1'), { end: at('2027-01-04T16:00:00Z'), updatedBy: 'bob' }));
    await assertSucceeds(deleteDoc(doc(bob, 'users/alice/timbrature/t1')));
  });

  it('una sola entrata e una sola uscita, anche se premono in due', async () => {
    await assertSucceeds(setDoc(doc(db('alice'), 'users/alice/timbrature/aperta'), aperta('alice')));
    await assertFails(setDoc(doc(db('bob'), 'users/alice/timbrature/aperta'), aperta('bob')));
    await assertFails(setDoc(doc(db('alice'), 'users/alice/timbrature/aperta'), aperta('alice', { start: at('2027-01-04T08:00:00Z') })));
    await assertSucceeds(updateDoc(doc(db('bob'), 'users/alice/timbrature/aperta'), { start: at('2027-01-04T06:50:00Z'), updatedBy: 'bob' }));
    await assertSucceeds(uscita(db('bob'), 'bob', 'alice', 't1'));
    await assertFails(uscita(db('alice'), 'alice', 'alice', 't2'));
  });

  it('esclusi estranei, colleghi e titolari', async () => {
    for (const uid of ['eve', 'carla']) {
      await assertFails(getDoc(doc(db(uid), 'users/alice/ore/impostazioni')));
      await assertFails(getDocs(collection(db(uid), 'users/alice/timbrature')));
      await assertFails(setDoc(doc(db(uid), 'users/alice/timbrature/aperta'), aperta(uid)));
    }
  });

  it('la condivisione la decide solo chi lavora, e solo con una sua Casa', async () => {
    const alice = doc(db('alice'), 'users/alice/ore/impostazioni');
    await assertFails(updateDoc(doc(db('bob'), 'users/alice/ore/impostazioni'), { dayMinutes: 60 }));
    await assertFails(setDoc(alice, ore({ agendaId: 'srl' })));
    await assertFails(setDoc(doc(db('bob'), 'users/bob/ore/impostazioni'), ore({ agendaId: 'srl' })));
    await assertSucceeds(setDoc(alice, ore({ agendaId: null })));
    await assertFails(getDocs(collection(db('bob'), 'users/alice/timbrature')));
    await assertSucceeds(getDocs(collection(db('alice'), 'users/alice/timbrature')));
    await assertSucceeds(setDoc(alice, ore({ enabled: false })));
    await assertFails(getDocs(collection(db('bob'), 'users/alice/timbrature')));
  });

  it('chi esce dalla famiglia non vede più le ore', async () => {
    await env.withSecurityRulesDisabled((ctx) => updateDoc(doc(ctx.firestore(), 'agendas/fam'), { members: ['bob'] }));
    await assertFails(getDocs(collection(db('bob'), 'users/alice/timbrature')));
  });

  it('niente firme false né orari impossibili', async () => {
    const bob = db('bob');
    await assertFails(setDoc(doc(bob, 'users/alice/timbrature/aperta'), aperta('bob', { startBy: 'alice' })));
    await assertFails(setDoc(doc(bob, 'users/alice/timbrature/x'), chiuso('bob', { startBy: 'alice' })));
    await assertFails(setDoc(doc(bob, 'users/alice/timbrature/x'), chiuso('bob', { endBy: 'alice' })));
    await assertFails(setDoc(doc(bob, 'users/alice/timbrature/x'), aperta('bob')));
    await assertFails(setDoc(doc(bob, 'users/alice/timbrature/x'), chiuso('bob', { end: at('2027-01-04T06:00:00Z') })));
    await assertFails(setDoc(doc(bob, 'users/alice/timbrature/x'), chiuso('bob', { end: at('2027-01-05T08:00:00Z') })));
    await assertSucceeds(setDoc(doc(bob, 'users/alice/timbrature/x'), chiuso('bob')));
  });
});

const turno = (date: string, from: string, to: string | null): Turno => {
  const p = parseTurno(date, from, to ?? '23:59', 'Europe/Rome');
  return { id: `${date}${from}`, date, start: p.start, end: to ? p.end : null, startBy: 'a', startByName: 'A', endBy: null, endByName: null };
};
const S = { dayMinutes: 480, monthMinutes: 9600 };

describe('Presenze: calcoli', () => {
  const now = new Date('2027-01-06T10:00:00Z'); // 11:00 a Roma

  it('somma più turni nello stesso giorno e confronta con le ore previste', () => {
    const m = monthSummary(
      [turno('2027-01-04', '08:00', '12:00'), turno('2027-01-04', '13:00', '17:30'), turno('2027-01-05', '08:00', '14:00'), turno('2027-01-06', '08:00', null)],
      S, '2027-01-06', now,
    );
    expect(m.days.map((d) => [d.date, d.minutes, d.running])).toEqual([['2027-01-06', 180, true], ['2027-01-05', 360, false], ['2027-01-04', 510, false]]);
    expect(m).toMatchObject({ minutes: 1050, missing: 8550, closedDays: 2, okDays: 1, balance: -90 });
  });

  it('pausa di oggi: la giornata non è ancora "sotto le ore"', () => {
    const m = monthSummary([turno('2027-01-06', '07:00', '10:00')], S, '2027-01-06', now);
    expect(m).toMatchObject({ closedDays: 0, balance: 0 });
  });

  it('turno oltre la mezzanotte e cambio dell’ora legale', () => {
    expect(turnoMinutes(turno('2027-01-04', '20:00', '02:00'), now)).toBe(360);
    // 28 marzo 2027: alle 2 si passa alle 3
    expect(turnoMinutes(turno('2027-03-27', '22:00', '06:00'), new Date('2027-04-01'))).toBe(420);
  });

  it('uscita dimenticata: non gonfia le ore', () => {
    expect(turnoMinutes(turno('2027-01-05', '08:00', null), now)).toBe(0);
  });

  it('orari non validi', () => {
    const { start, end } = parseTurno('2027-01-05', '08:00', '12:00', 'Europe/Rome');
    expect(turnoProblem(start, end, [], now)).toBeNull();
    expect(turnoProblem(start, end, [turno('2027-01-05', '11:00', '15:00')], now)).toMatch(/sovrappongono/);
    expect(turnoProblem(start, end, [turno('2027-01-05', '12:00', '15:00')], now)).toBeNull();
    const same = parseTurno('2027-01-04', '08:00', '08:00', 'Europe/Rome');
    expect(turnoProblem(same.start, same.end, [], now)).toMatch(/coincidere/);
    const late = parseTurno('2027-01-06', '08:00', '18:00', 'Europe/Rome');
    expect(turnoProblem(late.start, late.end, [], now)).toMatch(/futuro/);
  });

  it('formato', () => {
    expect([465, 480, 20, 0].map(formatMinutes)).toEqual(['7h 45m', '8h', '20m', '0m']);
    expect([30, -75, 0].map(formatDelta)).toEqual(['+30m', '−1h 15m', 'in pari']);
  });
});
