import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, deleteDoc, doc, getDoc, getDocs, setDoc, updateDoc } from 'firebase/firestore';
import { shoppingView, staleEntries, todayView, type ListEntry } from '../src/lib/lista';

let env: RulesTestEnvironment;

const entry = (over: Record<string, unknown> = {}) => ({
  text: 'Comprare il latte',
  list: 'spesa',
  date: null,
  done: false,
  createdBy: 'alice',
  createdByName: 'Alice',
  doneBy: null,
  doneByName: null,
  doneAt: null,
  ...over,
});

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-agendly',
    firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 },
  });
});
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'agendas/fam'), { name: 'Famiglia', kind: 'casa', ownerId: 'alice', members: ['alice', 'bob'], memberNames: { alice: 'Alice', bob: 'Bob' }, inviteCode: 'x'.repeat(32) });
    await setDoc(doc(db, 'agendas/srl'), { name: 'Srl', kind: 'lavoro', ownerId: 'alice', members: ['alice', 'bob'], admins: ['alice'], memberNames: {}, inviteCode: 'y'.repeat(32) });
  });
});
afterAll(() => env.cleanup());

describe('Lista da fare / spesa: regole', () => {
  it('lista personale: solo il proprietario', async () => {
    const alice = env.authenticatedContext('alice').firestore();
    const bob = env.authenticatedContext('bob').firestore();
    const ref = doc(alice, 'users/alice/lista/1');
    await assertSucceeds(setDoc(ref, entry({ list: 'oggi', date: '2026-12-02' })));
    await assertSucceeds(getDocs(collection(alice, 'users/alice/lista')));
    await assertSucceeds(updateDoc(ref, { done: true, doneBy: 'alice', doneByName: 'Alice' }));
    await assertFails(getDoc(doc(bob, 'users/alice/lista/1')));
    await assertFails(setDoc(doc(bob, 'users/alice/lista/2'), entry({ createdBy: 'bob' })));
    await assertFails(deleteDoc(doc(bob, 'users/alice/lista/1')));
    await assertSucceeds(deleteDoc(ref));
  });

  it('Casa: tutti i familiari aggiungono, spuntano ed eliminano', async () => {
    const alice = env.authenticatedContext('alice').firestore();
    const bob = env.authenticatedContext('bob').firestore();
    await assertSucceeds(setDoc(doc(alice, 'agendas/fam/lista/1'), entry()));
    await assertSucceeds(getDocs(collection(bob, 'agendas/fam/lista')));
    await assertSucceeds(updateDoc(doc(bob, 'agendas/fam/lista/1'), { done: true, doneBy: 'bob', doneByName: 'Bob' }));
    await assertSucceeds(updateDoc(doc(alice, 'agendas/fam/lista/1'), { done: false, doneBy: null, doneByName: null }));
    await assertSucceeds(deleteDoc(doc(bob, 'agendas/fam/lista/1')));
  });

  it('Casa: estranei esclusi, niente firme false', async () => {
    const alice = env.authenticatedContext('alice').firestore();
    const bob = env.authenticatedContext('bob').firestore();
    const eve = env.authenticatedContext('eve').firestore();
    await assertSucceeds(setDoc(doc(alice, 'agendas/fam/lista/1'), entry()));
    await assertFails(getDocs(collection(eve, 'agendas/fam/lista')));
    await assertFails(setDoc(doc(eve, 'agendas/fam/lista/2'), entry({ createdBy: 'eve' })));
    // Bob non può creare a nome di Alice né spuntare a nome di Alice
    await assertFails(setDoc(doc(bob, 'agendas/fam/lista/3'), entry()));
    await assertFails(updateDoc(doc(bob, 'agendas/fam/lista/1'), { done: true, doneBy: 'alice' }));
    // né cambiare autore o tipo di lista
    await assertFails(updateDoc(doc(bob, 'agendas/fam/lista/1'), { createdBy: 'bob' }));
    await assertFails(updateDoc(doc(bob, 'agendas/fam/lista/1'), { list: 'oggi', date: '2026-12-02' }));
  });

  it('rifiuta voci non valide', async () => {
    const alice = env.authenticatedContext('alice').firestore();
    await assertFails(setDoc(doc(alice, 'agendas/fam/lista/a'), entry({ text: '' })));
    await assertFails(setDoc(doc(alice, 'agendas/fam/lista/b'), entry({ text: 'x'.repeat(141) })));
    await assertFails(setDoc(doc(alice, 'agendas/fam/lista/c'), entry({ list: 'altro' })));
    await assertFails(setDoc(doc(alice, 'agendas/fam/lista/d'), entry({ list: 'oggi', date: null })));
    await assertFails(setDoc(doc(alice, 'agendas/fam/lista/e'), entry({ date: '2026-12-02' })));
    await assertFails(setDoc(doc(alice, 'agendas/fam/lista/f'), entry({ done: true, doneBy: 'alice' })));
    await assertFails(setDoc(doc(alice, 'agendas/fam/lista/g'), entry({ urgente: true })));
  });

  it('niente lista negli spazi Lavoro', async () => {
    const alice = env.authenticatedContext('alice').firestore();
    await assertFails(setDoc(doc(alice, 'agendas/srl/lista/1'), entry()));
    await assertFails(getDocs(collection(alice, 'agendas/srl/lista')));
  });
});

const e = (over: Partial<ListEntry>): ListEntry => ({
  id: Math.random().toString(36),
  text: 'x',
  list: 'oggi',
  date: '2026-12-02',
  done: false,
  createdBy: 'a',
  createdByName: 'A',
  doneBy: null,
  doneByName: null,
  createdAt: null,
  doneAt: null,
  ...over,
});

describe('Lista da fare / spesa: viste', () => {
  it('oggi: le voci aperte dei giorni prima slittano a oggi, quelle fatte no', () => {
    const v = todayView(
      [
        e({ id: 'oggi' }),
        e({ id: 'ieri-aperta', date: '2026-12-01' }),
        e({ id: 'ieri-fatta', date: '2026-12-01', done: true }),
        e({ id: 'oggi-fatta', done: true }),
        e({ id: 'domani', date: '2026-12-03' }),
        e({ id: 'spesa', list: 'spesa', date: null }),
      ],
      '2026-12-02',
    );
    expect(v.open.map((x) => x.id)).toEqual(['oggi', 'ieri-aperta']);
    expect(v.done.map((x) => x.id)).toEqual(['oggi-fatta']);
  });

  it('spesa: aperte e spuntate, a prescindere dalla data', () => {
    const v = shoppingView([e({ id: 'a', list: 'spesa', date: null }), e({ id: 'b', list: 'spesa', date: null, done: true }), e({ id: 'c' })]);
    expect(v.open.map((x) => x.id)).toEqual(['a']);
    expect(v.done.map((x) => x.id)).toEqual(['b']);
  });

  it('pulizia: solo voci da fare spuntate da più di 7 giorni', () => {
    const ids = staleEntries(
      [
        e({ id: 'vecchia', date: '2026-11-20', done: true }),
        e({ id: 'vecchia-aperta', date: '2026-11-20' }),
        e({ id: 'recente', date: '2026-11-30', done: true }),
        e({ id: 'spesa', list: 'spesa', date: null, done: true }),
      ],
      '2026-12-02',
    );
    expect(ids).toEqual(['vecchia']);
  });
});
