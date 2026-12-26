import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { arrayRemove, arrayUnion, serverTimestamp, deleteDoc, deleteField, doc, getDoc, getDocs, collection, query, setDoc, Timestamp, updateDoc, where, writeBatch } from 'firebase/firestore';

let env: RulesTestEnvironment;

const item = (over: Record<string, unknown> = {}) => ({
  type: 'attivita',
  title: 'Pagare fattura',
  description: '',
  date: '2026-03-29',
  time: '10:00',
  timezone: 'Europe/Rome',
  startAt: Timestamp.fromDate(new Date('2026-03-29T08:00:00Z')),
  category: 'lavoro',
  priority: 'urgente',
  status: 'da_fare',
  reminderMinutes: 15,
  remindAt: null,
  recurrence: 'none',
  completedAt: null,
  ...over,
});

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-agendly',
    firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 },
  });
});
beforeEach(() => env.clearFirestore());
afterAll(() => env.cleanup());

describe('Firestore rules', () => {
  it('il proprietario può creare, leggere, modificare ed eliminare le proprie voci', async () => {
    const db = env.authenticatedContext('alice').firestore();
    const ref = doc(db, 'users/alice/items/1');
    await assertSucceeds(setDoc(ref, item()));
    await assertSucceeds(getDoc(ref));
    await assertSucceeds(getDocs(collection(db, 'users/alice/items')));
    await assertSucceeds(updateDoc(ref, { status: 'completato' }));
    await assertSucceeds(deleteDoc(ref));
  });

  it('un altro utente non può leggere né scrivere le voci altrui', async () => {
    await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'users/alice/items/1'), item()));
    const bob = env.authenticatedContext('bob').firestore();
    await assertFails(getDoc(doc(bob, 'users/alice/items/1')));
    await assertFails(getDocs(collection(bob, 'users/alice/items')));
    await assertFails(setDoc(doc(bob, 'users/alice/items/2'), item()));
    await assertFails(updateDoc(doc(bob, 'users/alice/items/1'), { title: 'hack' }));
    await assertFails(deleteDoc(doc(bob, 'users/alice/items/1')));
  });

  it('il profilo registra l’accettazione dei Termini, con valori validi', async () => {
    const db = env.authenticatedContext('alice').firestore();
    const ref = doc(db, 'users/alice');
    await assertSucceeds(setDoc(ref, { displayName: 'Alice', termsVersion: '2026-12-07', termsAcceptedAt: Timestamp.now() }));
    await assertFails(setDoc(ref, { termsVersion: 42 }, { merge: true }));
    await assertFails(setDoc(ref, { termsAcceptedAt: 'ieri' }, { merge: true }));
  });

  it('gli utenti non autenticati non hanno accesso', async () => {
    const anon = env.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(anon, 'users/alice')));
    await assertFails(setDoc(doc(anon, 'users/alice/items/1'), item()));
  });

  it('rifiuta voci non valide', async () => {
    const db = env.authenticatedContext('alice').firestore();
    await assertFails(setDoc(doc(db, 'users/alice/items/a'), item({ title: '' })));
    await assertFails(setDoc(doc(db, 'users/alice/items/b'), item({ priority: 'altissima' })));
    await assertFails(setDoc(doc(db, 'users/alice/items/c'), item({ date: '29/03/2026' })));
    await assertFails(setDoc(doc(db, 'users/alice/items/d'), item({ owner: 'bob' })));
    await assertFails(setDoc(doc(db, 'users/alice/items/e'), item({ reminderMinutes: -5 })));
    await assertFails(setDoc(doc(db, 'users/alice/items/f'), item({ endDate: '2026-03-28' })));
    await assertSucceeds(setDoc(doc(db, 'users/alice/items/g'), item({ endDate: '2026-03-30', endTime: '18:00', endAt: Timestamp.now() })));
  });

  it('link del feed iCal: ognuno legge solo i propri, nessuno li scrive dall’app', async () => {
    await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'feedTokens/tok123'), { uid: 'alice' }));
    const alice = env.authenticatedContext('alice').firestore();
    const bob = env.authenticatedContext('bob').firestore();
    await assertSucceeds(getDocs(query(collection(alice, 'feedTokens'), where('uid', '==', 'alice'))));
    await assertFails(getDoc(doc(bob, 'feedTokens/tok123')));
    await assertFails(getDocs(collection(bob, 'feedTokens')));
    await assertFails(setDoc(doc(alice, 'feedTokens/mio'), { uid: 'alice' }));
    await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'taccaLinks/abc'), { uid: 'alice' }));
    await assertSucceeds(getDocs(query(collection(alice, 'taccaLinks'), where('uid', '==', 'alice'))));
    await assertFails(getDoc(doc(bob, 'taccaLinks/abc')));
    await assertFails(setDoc(doc(alice, 'taccaLinks/mio'), { uid: 'alice' }));
  });

  it('profilo e token FCM: solo il proprietario', async () => {
    const alice = env.authenticatedContext('alice').firestore();
    const bob = env.authenticatedContext('bob').firestore();
    const profile = { displayName: 'Alice', email: 'a@x.it', timezone: 'Europe/Rome', notificationsEnabled: false, theme: 'system' };
    await assertSucceeds(setDoc(doc(alice, 'users/alice'), profile));
    await assertFails(getDoc(doc(bob, 'users/alice')));
    await assertFails(setDoc(doc(alice, 'users/alice'), { ...profile, isAdmin: true }));
    await assertSucceeds(setDoc(doc(alice, 'users/alice/fcmTokens/tok1'), { token: 'tok1', userAgent: 'test' }));
    await assertFails(setDoc(doc(alice, 'users/alice/fcmTokens/tok2'), { token: 'altro', userAgent: 'test' }));
    await assertFails(getDoc(doc(bob, 'users/alice/fcmTokens/tok1')));
  });

  it('agende condivise: accesso solo ai membri, ingresso solo con il codice di invito', async () => {
    const code = 'c'.repeat(32);
    const alice = env.authenticatedContext('alice').firestore();
    const bob = env.authenticatedContext('bob').firestore();
    const batch = writeBatch(alice);
    batch.set(doc(alice, 'agendas/fam'), { name: 'Famiglia', ownerId: 'alice', members: ['alice'], memberNames: { alice: 'Alice' }, inviteCode: code });
    batch.set(doc(alice, `agendaInvites/${code}`), { agendaId: 'fam', name: 'Famiglia', ownerName: 'Alice' });
    await assertSucceeds(batch.commit());
    await assertSucceeds(setDoc(doc(alice, 'agendas/fam/items/1'), item({ createdBy: 'alice' })));

    await assertFails(getDoc(doc(bob, 'agendas/fam')));
    await assertFails(getDoc(doc(bob, 'agendas/fam/items/1')));
    await assertFails(setDoc(doc(bob, 'agendas/altra'), { name: 'X', ownerId: 'alice', members: ['alice'], memberNames: {}, inviteCode: code }));
    await assertSucceeds(getDoc(doc(bob, `agendaInvites/${code}`)));
    await assertFails(getDocs(collection(bob, 'agendaInvites')));

    await assertFails(updateDoc(doc(bob, 'agendas/fam'), { members: arrayUnion('bob'), 'memberNames.bob': 'Bob', joinCode: 'sbagliato'.padEnd(32, 'x') }));
    await assertSucceeds(updateDoc(doc(bob, 'agendas/fam'), { members: arrayUnion('bob'), 'memberNames.bob': 'Bob', joinCode: code }));
    await assertSucceeds(getDoc(doc(bob, 'agendas/fam/items/1')));
    await assertSucceeds(getDocs(query(collection(bob, 'agendas'), where('members', 'array-contains', 'bob'))));
    await assertSucceeds(setDoc(doc(bob, 'agendas/fam/items/2'), item({ createdBy: 'bob' })));
    await assertFails(setDoc(doc(bob, 'agendas/fam/items/3'), item({ createdBy: 'alice' })));
    await assertFails(updateDoc(doc(bob, 'agendas/fam'), { name: 'Mia' }));
    await assertFails(updateDoc(doc(bob, 'agendas/fam'), { members: arrayRemove('alice'), 'memberNames.alice': deleteField() }));

    await assertSucceeds(updateDoc(doc(bob, 'agendas/fam'), { members: arrayRemove('bob'), 'memberNames.bob': deleteField() }));
    await assertFails(getDoc(doc(bob, 'agendas/fam/items/1')));
  });

  it('inviti con scadenza: dopo la data il link non fa più entrare, e la scadenza non supera 31 giorni', async () => {
    const code = 'e'.repeat(32);
    const day = 86_400_000;
    await env.withSecurityRulesDisabled((ctx) =>
      setDoc(doc(ctx.firestore(), 'agendas/fam'), { name: 'Famiglia', ownerId: 'alice', members: ['alice'], memberNames: { alice: 'Alice' }, inviteCode: code, inviteExpiresAt: Timestamp.fromMillis(Date.now() - day) }),
    );
    const bob = env.authenticatedContext('bob').firestore();
    await assertFails(updateDoc(doc(bob, 'agendas/fam'), { members: arrayUnion('bob'), 'memberNames.bob': 'Bob', joinCode: code }));

    const alice = env.authenticatedContext('alice').firestore();
    await assertFails(updateDoc(doc(alice, 'agendas/fam'), { inviteExpiresAt: Timestamp.fromMillis(Date.now() + 60 * day) }));
    await assertSucceeds(updateDoc(doc(alice, 'agendas/fam'), { inviteExpiresAt: Timestamp.fromMillis(Date.now() + 14 * day) }));
    await assertSucceeds(updateDoc(doc(bob, 'agendas/fam'), { members: arrayUnion('bob'), 'memberNames.bob': 'Bob', joinCode: code }));
  });

  it('chi gestisce rimuove un membro e rinnova il link nello stesso momento', async () => {
    const old = 'o'.repeat(32);
    const next = 'n'.repeat(32);
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'agendas/fam'), { name: 'Famiglia', ownerId: 'alice', members: ['alice', 'bob'], memberNames: { alice: 'Alice', bob: 'Bob' }, inviteCode: old });
      await setDoc(doc(ctx.firestore(), `agendaInvites/${old}`), { agendaId: 'fam', name: 'Famiglia', ownerName: 'Alice' });
    });
    const alice = env.authenticatedContext('alice').firestore();
    const batch = writeBatch(alice);
    batch.update(doc(alice, 'agendas/fam'), { members: arrayRemove('bob'), 'memberNames.bob': deleteField(), inviteCode: next, inviteExpiresAt: Timestamp.fromMillis(Date.now() + 14 * 86_400_000) });
    batch.delete(doc(alice, `agendaInvites/${old}`));
    batch.set(doc(alice, `agendaInvites/${next}`), { agendaId: 'fam', name: 'Famiglia', ownerName: 'Alice', kind: 'casa', expiresAt: Timestamp.fromMillis(Date.now() + 14 * 86_400_000) });
    await assertSucceeds(batch.commit());
    const bob = env.authenticatedContext('bob').firestore();
    await assertFails(updateDoc(doc(bob, 'agendas/fam'), { members: arrayUnion('bob'), 'memberNames.bob': 'Bob', joinCode: old }));
  });

  describe('limiti dei piani (solo con config/billing.enforce)', () => {
    const fam = (members: string[]) => ({ name: 'Famiglia', ownerId: 'alice', members, memberNames: Object.fromEntries(members.map((m) => [m, m])), inviteCode: 'f'.repeat(32) });
    const join = (uid: string) => updateDoc(doc(env.authenticatedContext(uid).firestore(), 'agendas/fam'), { members: arrayUnion(uid), [`memberNames.${uid}`]: uid, joinCode: 'f'.repeat(32) });

    it('in beta (limiti spenti) la Casa accetta più di 4 persone', async () => {
      await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'agendas/fam'), fam(['alice', 'b', 'c', 'd'])));
      await assertSucceeds(join('e'));
    });

    it('con i limiti attivi: Gratis fino a 4 in Casa, Famiglia oltre', async () => {
      await env.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), 'config/billing'), { enforce: true });
        await setDoc(doc(ctx.firestore(), 'agendas/fam'), fam(['alice', 'b', 'c', 'd']));
      });
      await assertFails(join('e'));
      await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'entitlements/alice'), { plan: 'famiglia' }));
      await assertSucceeds(join('e'));
    });

    it('con i limiti attivi: Lavoro Gratis fino a 3 persone', async () => {
      await env.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), 'config/billing'), { enforce: true });
        await setDoc(doc(ctx.firestore(), 'agendas/fam'), { ...fam(['alice', 'b', 'c']), kind: 'lavoro', admins: ['alice'] });
      });
      await assertFails(join('d'));
      await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'entitlements/alice'), { plan: 'lavoro' }));
      await assertSucceeds(join('d'));
    });

    it('il piano lo scrive solo il server; ognuno legge solo il proprio', async () => {
      await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'entitlements/alice'), { plan: 'gratis' }));
      const alice = env.authenticatedContext('alice').firestore();
      await assertSucceeds(getDoc(doc(alice, 'entitlements/alice')));
      await assertFails(setDoc(doc(alice, 'entitlements/alice'), { plan: 'lavoro' }));
      await assertFails(getDoc(doc(env.authenticatedContext('bob').firestore(), 'entitlements/alice')));
      await assertSucceeds(getDoc(doc(alice, 'config/billing')));
      await assertFails(setDoc(doc(alice, 'config/billing'), { enforce: false }));
    });
  });

  describe('spazi Casa e Lavoro: privacy tra titolari, dipendenti e familiari', () => {
    // tito: titolare di Rossi Srl. dino e dora: dipendenti. fede: familiare di dino.
    const work = { name: 'Rossi Srl', kind: 'lavoro', ownerId: 'tito', members: ['tito', 'dino', 'dora'], admins: ['tito'], memberNames: { tito: 'Tito', dino: 'Dino', dora: 'Dora' }, inviteCode: 'w'.repeat(32) };
    const home = { name: 'Casa Dino', kind: 'casa', ownerId: 'dino', members: ['dino', 'fede'], memberNames: { dino: 'Dino', fede: 'Fede' }, inviteCode: 'h'.repeat(32) };
    const wItem = (over: Record<string, unknown> = {}) => item({ createdBy: 'tito', assignees: ['dino'], visibility: 'assegnati', ...over });

    beforeEach(async () => {
      await env.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        await setDoc(doc(db, 'agendas/srl'), work);
        await setDoc(doc(db, 'agendas/casa'), home);
        await setDoc(doc(db, 'agendas/srl/items/dino1'), wItem());
        await setDoc(doc(db, 'agendas/srl/items/dora1'), wItem({ assignees: ['dora'] }));
        await setDoc(doc(db, 'agendas/srl/items/team1'), wItem({ assignees: ['tito'], visibility: 'team' }));
        await setDoc(doc(db, 'agendas/casa/items/cena'), item({ category: 'famiglia', createdBy: 'fede' }));
        await setDoc(doc(db, 'users/dino/items/medico'), item({ category: 'salute' }));
      });
    });

    const as = (uid: string) => env.authenticatedContext(uid).firestore();

    it('il titolare legge tutti gli impegni di lavoro dei dipendenti', async () => {
      const tito = as('tito');
      await assertSucceeds(getDocs(collection(tito, 'agendas/srl/items')));
      await assertSucceeds(getDoc(doc(tito, 'agendas/srl/items/dino1')));
      await assertSucceeds(getDoc(doc(tito, 'agendas/srl/items/dora1')));
    });

    it('il titolare non vede mai gli impegni di casa o personali dei dipendenti', async () => {
      const tito = as('tito');
      await assertFails(getDoc(doc(tito, 'agendas/casa')));
      await assertFails(getDoc(doc(tito, 'agendas/casa/items/cena')));
      await assertFails(getDocs(collection(tito, 'agendas/casa/items')));
      await assertFails(getDoc(doc(tito, 'users/dino/items/medico')));
      await assertFails(getDocs(collection(tito, 'users/dino/items')));
    });

    it('i familiari vedono solo la casa, mai lo spazio Lavoro', async () => {
      const fede = as('fede');
      await assertSucceeds(getDocs(collection(fede, 'agendas/casa/items')));
      await assertFails(getDoc(doc(fede, 'agendas/srl')));
      await assertFails(getDoc(doc(fede, 'agendas/srl/items/dino1')));
      await assertFails(getDocs(collection(fede, 'agendas/srl/items')));
      await assertFails(getDocs(query(collection(fede, 'agendas/srl/items'), where('visibility', '==', 'team'))));
    });

    it('il dipendente vede i propri impegni e quelli del team, non quelli dei colleghi', async () => {
      const dino = as('dino');
      await assertSucceeds(getDoc(doc(dino, 'agendas/srl/items/dino1')));
      await assertSucceeds(getDoc(doc(dino, 'agendas/srl/items/team1')));
      await assertFails(getDoc(doc(dino, 'agendas/srl/items/dora1')));
      await assertFails(getDocs(collection(dino, 'agendas/srl/items')));
      await assertSucceeds(getDocs(query(collection(dino, 'agendas/srl/items'), where('assignees', 'array-contains', 'dino'))));
      await assertSucceeds(getDocs(query(collection(dino, 'agendas/srl/items'), where('visibility', '==', 'team'))));
      await assertFails(getDocs(query(collection(dino, 'agendas/srl/items'), where('assignees', 'array-contains', 'dora'))));
    });

    it('le query con finestra temporale (recenti + ricorrenti) restano permesse al dipendente', async () => {
      const col = collection(as('dino'), 'agendas/srl/items');
      await assertSucceeds(getDocs(query(col, where('assignees', 'array-contains', 'dino'), where('date', '>=', '2025-12-07'))));
      await assertSucceeds(getDocs(query(col, where('assignees', 'array-contains', 'dino'), where('recurrence', 'in', ['daily', 'weekly', 'monthly', 'yearly']))));
      await assertSucceeds(getDocs(query(col, where('visibility', '==', 'team'), where('date', '<', '2025-12-07'))));
      await assertFails(getDocs(query(col, where('date', '>=', '2025-12-07'))));
    });

    it('il dipendente crea impegni di lavoro solo per sé; il titolare li assegna a chiunque nel team', async () => {
      const dino = as('dino');
      await assertSucceeds(setDoc(doc(dino, 'agendas/srl/items/n1'), wItem({ createdBy: 'dino' })));
      await assertFails(setDoc(doc(dino, 'agendas/srl/items/n2'), wItem({ createdBy: 'dino', assignees: ['dora'] })));
      await assertFails(setDoc(doc(dino, 'agendas/srl/items/n3'), wItem({ createdBy: 'dino', visibility: 'team' })));
      await assertFails(setDoc(doc(dino, 'agendas/srl/items/n4'), item({ createdBy: 'dino' })));
      const tito = as('tito');
      await assertSucceeds(setDoc(doc(tito, 'agendas/srl/items/n5'), wItem({ assignees: ['dino', 'dora'] })));
      await assertSucceeds(setDoc(doc(tito, 'agendas/srl/items/n6'), wItem({ visibility: 'team' })));
      await assertFails(setDoc(doc(tito, 'agendas/srl/items/n7'), wItem({ assignees: ['fede'] })));
      await assertFails(setDoc(doc(tito, 'agendas/srl/items/n8'), wItem({ assignees: [] })));
    });

    it('le agende di casa non accettano campi di lavoro, quelle personali nemmeno', async () => {
      await assertFails(setDoc(doc(as('fede'), 'agendas/casa/items/x'), item({ createdBy: 'fede', assignees: ['fede'], visibility: 'assegnati' })));
      await assertFails(setDoc(doc(as('dino'), 'users/dino/items/x'), item({ assignees: ['tito'], visibility: 'team' })));
    });

    it('il dipendente modifica i propri impegni ma non li riassegna, né tocca quelli del team o dei colleghi', async () => {
      const dino = as('dino');
      await assertSucceeds(updateDoc(doc(dino, 'agendas/srl/items/dino1'), { status: 'completato' }));
      await assertFails(updateDoc(doc(dino, 'agendas/srl/items/dino1'), { assignees: ['dora'] }));
      await assertFails(updateDoc(doc(dino, 'agendas/srl/items/dino1'), { visibility: 'team' }));
      await assertFails(updateDoc(doc(dino, 'agendas/srl/items/team1'), { title: 'Annullata' }));
      await assertFails(updateDoc(doc(dino, 'agendas/srl/items/dora1'), { status: 'completato' }));
      await assertFails(deleteDoc(doc(dino, 'agendas/srl/items/dino1')));
      await assertSucceeds(updateDoc(doc(as('tito'), 'agendas/srl/items/dino1'), { assignees: ['dora'] }));
      await assertSucceeds(deleteDoc(doc(as('tito'), 'agendas/srl/items/dora1')));
    });

    it('ruoli: solo il fondatore nomina i titolari; un titolare rimuove dipendenti ma non ne aggiunge', async () => {
      await assertFails(updateDoc(doc(as('dino'), 'agendas/srl'), { admins: arrayUnion('dino') }));
      await assertSucceeds(updateDoc(doc(as('tito'), 'agendas/srl'), { admins: arrayUnion('dora') }));
      const dora = as('dora');
      await assertSucceeds(getDocs(collection(dora, 'agendas/srl/items')));
      await assertFails(updateDoc(doc(dora, 'agendas/srl'), { admins: arrayRemove('tito') }));
      await assertFails(updateDoc(doc(dora, 'agendas/srl'), { members: arrayUnion('fede'), 'memberNames.fede': 'Fede' }));
      await assertSucceeds(updateDoc(doc(dora, 'agendas/srl'), { members: arrayRemove('dino'), 'memberNames.dino': deleteField() }));
      await assertFails(getDoc(doc(as('dino'), 'agendas/srl/items/dino1')));
      // Un titolare non può diventare membro della casa di un dipendente senza invito.
      await assertFails(updateDoc(doc(dora, 'agendas/casa'), { members: arrayUnion('dora'), 'memberNames.dora': 'Dora', joinCode: 'x'.repeat(32) }));
    });

    it('il tipo di agenda non si può cambiare e lo spazio Lavoro richiede il fondatore tra i titolari', async () => {
      await assertFails(updateDoc(doc(as('dino'), 'agendas/casa'), { kind: 'lavoro', admins: ['dino'] }));
      await assertFails(updateDoc(doc(as('tito'), 'agendas/srl'), { kind: 'casa' }));
      await assertFails(updateDoc(doc(as('tito'), 'agendas/srl'), { admins: ['dino'] }));
      await assertFails(setDoc(doc(as('tito'), 'agendas/srl2'), { ...work, members: ['tito'], admins: ['tito', 'dino'] }));
      await assertSucceeds(setDoc(doc(as('tito'), 'agendas/srl3'), { ...work, members: ['tito'], admins: ['tito'], memberNames: { tito: 'Tito' } }));
      await assertFails(setDoc(doc(as('tito'), 'agendas/srl4'), { ...work, members: ['tito'], admins: [] }));
    });

    it('ingresso con invito come dipendente e uscita (anche da titolare)', async () => {
      const code = work.inviteCode;
      const nina = as('nina');
      await assertSucceeds(updateDoc(doc(nina, 'agendas/srl'), { members: arrayUnion('nina'), 'memberNames.nina': 'Nina', joinCode: code }));
      await assertFails(getDocs(collection(nina, 'agendas/srl/items')));
      await assertFails(updateDoc(doc(as('ugo'), 'agendas/srl'), { members: arrayUnion('ugo'), admins: arrayUnion('ugo'), 'memberNames.ugo': 'Ugo', joinCode: code }));
      await assertSucceeds(updateDoc(doc(as('tito'), 'agendas/srl'), { admins: arrayUnion('dora') }));
      await assertFails(updateDoc(doc(as('dora'), 'agendas/srl'), { members: arrayRemove('dora'), 'memberNames.dora': deleteField() }));
      await assertSucceeds(updateDoc(doc(as('dora'), 'agendas/srl'), { members: arrayRemove('dora'), admins: arrayRemove('dora'), 'memberNames.dora': deleteField() }));
    });

    it('la firma delle modifiche è sempre di chi scrive, con l’ora del server', async () => {
      const dino = as('dino');
      const ref = doc(dino, 'agendas/casa/items/cena');
      await assertSucceeds(updateDoc(ref, { title: 'Cena', lastEdit: { by: 'dino', name: 'Dino', kind: 'modifica', fields: ['titolo'], at: serverTimestamp() } }));
      await assertFails(updateDoc(ref, { title: 'Cena!', lastEdit: { by: 'fede', name: 'Fede', kind: 'modifica', fields: ['titolo'], at: serverTimestamp() } }));
      await assertFails(updateDoc(ref, { lastEdit: { by: 'dino', kind: 'modifica', at: Timestamp.fromDate(new Date('2020-01-01')) } }));
      await assertFails(updateDoc(ref, { lastEdit: { by: 'dino', kind: 'boh', at: serverTimestamp() } }));
      // dopo la firma si può eliminare
      await assertSucceeds(updateDoc(ref, { lastEdit: { by: 'dino', name: 'Dino', kind: 'eliminato', at: serverTimestamp() } }));
      await assertSucceeds(deleteDoc(ref));
    });

    it('commenti: solo chi vede l’impegno, firmati da sé; si cancellano i propri', async () => {
      const c = (by: string, text = 'Ci sono') => ({ by, name: by, text, createdAt: serverTimestamp() });
      // Casa: i familiari commentano
      await assertSucceeds(setDoc(doc(as('fede'), 'agendas/casa/items/cena/commenti/c1'), c('fede')));
      await assertSucceeds(getDocs(collection(as('dino'), 'agendas/casa/items/cena/commenti')));
      await assertFails(setDoc(doc(as('dino'), 'agendas/casa/items/cena/commenti/c2'), c('fede')));
      await assertFails(setDoc(doc(as('dino'), 'agendas/casa/items/cena/commenti/c3'), c('dino', '')));
      await assertFails(getDocs(collection(as('tito'), 'agendas/casa/items/cena/commenti')));
      await assertFails(updateDoc(doc(as('fede'), 'agendas/casa/items/cena/commenti/c1'), { text: 'Non ci sono' }));
      await assertSucceeds(deleteDoc(doc(as('fede'), 'agendas/casa/items/cena/commenti/c1')));
      // Lavoro: dora non vede l'impegno di dino, quindi niente commenti
      await assertSucceeds(setDoc(doc(as('dino'), 'agendas/srl/items/dino1/commenti/w1'), c('dino')));
      await assertSucceeds(getDocs(collection(as('tito'), 'agendas/srl/items/dino1/commenti')));
      await assertFails(getDocs(collection(as('dora'), 'agendas/srl/items/dino1/commenti')));
      await assertFails(setDoc(doc(as('dora'), 'agendas/srl/items/dino1/commenti/w2'), c('dora')));
      // si cancella il proprio; il titolare modera
      await assertFails(deleteDoc(doc(as('dora'), 'agendas/srl/items/dino1/commenti/w1')));
      await assertSucceeds(deleteDoc(doc(as('tito'), 'agendas/srl/items/dino1/commenti/w1')));
    });

    it('un titolare rigenera il link di invito', async () => {
      await assertSucceeds(updateDoc(doc(as('tito'), 'agendas/srl'), { admins: arrayUnion('dora') }));
      const dora = as('dora');
      const code = 'n'.repeat(32);
      const batch = writeBatch(dora);
      batch.update(doc(dora, 'agendas/srl'), { inviteCode: code });
      batch.set(doc(dora, `agendaInvites/${code}`), { agendaId: 'srl', name: 'Rossi Srl', ownerName: 'Dora', kind: 'lavoro' });
      await assertSucceeds(batch.commit());
      await assertFails(updateDoc(doc(as('dino'), 'agendas/srl'), { inviteCode: 'z'.repeat(32) }));
    });
  });
  it('l’esito dell’avviso “nuovo impegno” lo legge solo chi ha creato l’impegno e nessuno lo scrive', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'agendas/fam'), { name: 'Famiglia', ownerId: 'alice', members: ['alice', 'bob'], memberNames: {}, inviteCode: 'x'.repeat(16) });
      await setDoc(doc(ctx.firestore(), 'agendas/fam/avvisi/i1'), { createdBy: 'bob', status: 'inviato', recipients: ['alice'] });
    });
    await assertSucceeds(getDoc(doc(env.authenticatedContext('bob').firestore(), 'agendas/fam/avvisi/i1')));
    await assertFails(getDoc(doc(env.authenticatedContext('alice').firestore(), 'agendas/fam/avvisi/i1')));
    await assertFails(getDoc(doc(env.authenticatedContext('bob').firestore(), 'agendas/fam/avvisi/assente')));
    await assertFails(setDoc(doc(env.authenticatedContext('bob').firestore(), 'agendas/fam/avvisi/i2'), { createdBy: 'bob', status: 'inviato' }));
  });
});
