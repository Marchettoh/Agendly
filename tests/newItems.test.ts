import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { initializeApp, deleteApp } from '../functions/node_modules/firebase-admin/lib/app/index.js';
import { getFirestore, Timestamp } from '../functions/node_modules/firebase-admin/lib/firestore/index.js';
import { buildNewItemMessage, newItemRecipients, notifyExternalPersonalItem, notifyNewItem } from '../functions/src/newItems';

process.env.FIRESTORE_EMULATOR_HOST ??= '127.0.0.1:8080';
const app = initializeApp({ projectId: 'demo-agendly' }, 'new-items-test');
const db = getFirestore(app);

const item = {
  title: 'Sopralluogo cantiere',
  description: 'Portare i DPI',
  date: '2026-12-03',
  time: '09:30',
  timezone: 'Europe/Rome',
  startAt: Timestamp.fromDate(new Date('2026-12-03T08:30:00Z')),
  priority: 'media',
  createdBy: 'dino',
  createdByName: 'Dino',
};

type Sent = { tokens: string[]; data: Record<string, string>; webpush: { headers: Record<string, string> }; android: { priority: string } };
const okSend = () => vi.fn(async ({ tokens }: { tokens: string[] }) => ({ successCount: tokens.length, responses: tokens.map(() => ({ success: true })) }));

beforeEach(async () => {
  await fetch('http://127.0.0.1:8080/emulator/v1/projects/demo-agendly/databases/(default)/documents', { method: 'DELETE' });
});
afterAll(() => deleteApp(app));

describe('destinatari dell’avviso “nuovo impegno”', () => {
  it('Casa: tutti i familiari tranne chi lo ha creato', () => {
    expect(newItemRecipients({ members: ['anna', 'bob', 'carlo'] }, { createdBy: 'bob' })).toEqual(['anna', 'carlo']);
  });
  it('Lavoro, impegno per il team: tutta l’azienda tranne chi lo ha creato', () => {
    const a = { kind: 'lavoro', members: ['tito', 'dino', 'dora', 'ugo'], admins: ['tito'] };
    expect(newItemRecipients(a, { createdBy: 'tito', assignees: ['dino'], visibility: 'team' })).toEqual(['dino', 'dora', 'ugo']);
  });
  it('Lavoro, impegno riservato: titolari e assegnatari, non i colleghi che non possono vederlo', () => {
    const a = { kind: 'lavoro', members: ['tito', 'dino', 'dora', 'ugo'], admins: ['tito', 'ugo'] };
    expect(newItemRecipients(a, { createdBy: 'dino', assignees: ['dino'], visibility: 'assegnati' })).toEqual(['tito', 'ugo']);
    expect(newItemRecipients(a, { createdBy: 'tito', assignees: ['dora', 'ex'], visibility: 'assegnati' })).toEqual(['dora', 'ugo']);
  });
});

describe('notifyNewItem', () => {
  it('invia un avviso urgente ad alta priorità a ogni membro e registra chi non è raggiungibile', async () => {
    await db.doc('agendas/fam').set({ name: 'Famiglia', ownerId: 'anna', members: ['anna', 'dino', 'bob', 'carlo'], memberNames: { anna: 'Anna', bob: 'Bob', carlo: 'Carlo', dino: 'Dino' }, inviteCode: 'x' });
    await db.doc('users/anna/fcmTokens/ta1').set({ token: 'ta1' });
    await db.doc('users/anna/fcmTokens/ta2').set({ token: 'ta2' });
    await db.doc('users/bob/fcmTokens/tb').set({ token: 'tb' });
    await db.doc('users/dino/fcmTokens/td').set({ token: 'td' });
    // carlo non ha attivato le notifiche
    const send = okSend();
    const r = await notifyNewItem(db, { sendEachForMulticast: send } as never, 'fam', 'i1', item);

    expect(r?.recipients.sort()).toEqual(['anna', 'bob', 'carlo']);
    expect(r?.delivered.sort()).toEqual(['anna', 'bob']);
    expect(r?.noDevice).toEqual(['carlo']);
    expect(r?.sent).toBe(3);
    const calls = send.mock.calls.map((c) => c[0] as unknown as Sent);
    expect(calls.flatMap((c) => c.tokens).sort()).toEqual(['ta1', 'ta2', 'tb']); // mai a chi lo ha creato
    for (const c of calls) {
      expect(c.webpush.headers.Urgency).toBe('high');
      expect(c.android.priority).toBe('high');
      expect(c.data.urgent).toBe('true');
      expect(c.data.kind).toBe('nuovo');
      expect(c.data.title).toBe('Nuovo impegno · Sopralluogo cantiere');
      expect(c.data.body).toContain('Dino ha aggiunto un impegno in Famiglia');
      expect(c.data.body).toContain('Giovedì 3 dicembre, 09:30');
    }
    const report = (await db.doc('agendas/fam/avvisi/i1').get()).data();
    expect(report?.status).toBe('inviato');
    expect(report?.createdBy).toBe('dino');
    expect(report?.noDeviceNames).toEqual(['Carlo']);
  });

  it('se il trigger viene ripetuto l’avviso parte una sola volta', async () => {
    await db.doc('agendas/fam').set({ name: 'Famiglia', ownerId: 'anna', members: ['anna', 'dino'], memberNames: {}, inviteCode: 'x' });
    await db.doc('users/anna/fcmTokens/ta').set({ token: 'ta' });
    const send = okSend();
    await Promise.all([
      notifyNewItem(db, { sendEachForMulticast: send } as never, 'fam', 'i2', item),
      notifyNewItem(db, { sendEachForMulticast: send } as never, 'fam', 'i2', item),
    ]);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('rimuove i token scaduti e segnala il membro come non raggiungibile', async () => {
    await db.doc('agendas/fam').set({ name: 'Famiglia', ownerId: 'anna', members: ['anna', 'dino'], memberNames: { anna: 'Anna' }, inviteCode: 'x' });
    await db.doc('users/anna/fcmTokens/old').set({ token: 'old' });
    const send = vi.fn(async ({ tokens }: { tokens: string[] }) => ({ successCount: 0, responses: tokens.map(() => ({ success: false, error: { code: 'messaging/registration-token-not-registered' } })) }));
    const r = await notifyNewItem(db, { sendEachForMulticast: send } as never, 'fam', 'i3', item);
    expect(r?.noDevice).toEqual(['anna']);
    expect((await db.doc('users/anna/fcmTokens/old').get()).exists).toBe(false);
  });

  it('il messaggio di un impegno senza orario indica “in giornata”', () => {
    const m = buildNewItemMessage('x', { ...item, time: null, startAt: Timestamp.fromDate(new Date('2026-12-02T23:00:00Z')) }, 'Rossi Srl', 'u');
    expect(m.body.split('\n')[1]).toBe('Giovedì 3 dicembre (in giornata)');
    expect(m.tag).toBe('nuovo-x');
  });
});

describe('impegni creati dal gestionale Frame Lab', () => {
  it('nello spazio Lavoro avvisa anche chi lo ha creato, ma non i familiari', async () => {
    await db.doc('agendas/fl').set({ name: 'Frame Lab', kind: 'lavoro', ownerId: 'marco', admins: ['marco'], members: ['marco'], memberNames: { marco: 'Marco' }, inviteCode: 'x' });
    await db.doc('agendas/fam').set({ name: 'Family', ownerId: 'marco', members: ['marco', 'mati'], memberNames: {}, inviteCode: 'y' });
    await db.doc('users/marco/fcmTokens/tm').set({ token: 'tm' });
    await db.doc('users/mati/fcmTokens/tt').set({ token: 'tt' });
    const send = okSend();
    const r = await notifyNewItem(db, { sendEachForMulticast: send } as never, 'fl', 'f1', { ...item, createdBy: 'marco', createdByName: 'Marco', assignees: ['marco'], visibility: 'assegnati', source: 'framelab' });
    expect(r?.delivered).toEqual(['marco']);
    const sent = send.mock.calls.map((c) => c[0] as unknown as Sent);
    expect(sent.flatMap((c) => c.tokens)).toEqual(['tm']);
    expect(sent[0].data.body).toContain('Hai aggiunto un impegno da Frame Lab in Frame Lab');
  });

  it('impegni creati nell’app Agendly: chi li crea non riceve l’avviso', () => {
    expect(newItemRecipients({ kind: 'lavoro', members: ['marco'], admins: ['marco'] }, { createdBy: 'marco', assignees: ['marco'], visibility: 'assegnati' })).toEqual([]);
  });

  it('agenda personale: avviso al proprietario solo se l’impegno arriva da Frame Lab', async () => {
    await db.doc('users/marco/fcmTokens/tm').set({ token: 'tm' });
    const send = okSend();
    expect(await notifyExternalPersonalItem(db, { sendEachForMulticast: send } as never, 'marco', 'p0', item)).toBeNull();
    const r = await notifyExternalPersonalItem(db, { sendEachForMulticast: send } as never, 'marco', 'p1', { ...item, createdBy: undefined, source: 'framelab' });
    expect(r?.delivered).toEqual(['marco']);
    expect(send).toHaveBeenCalledTimes(1);
    expect((send.mock.calls[0][0] as unknown as Sent).data.body).toContain('Hai aggiunto un impegno da Frame Lab');
    await notifyExternalPersonalItem(db, { sendEachForMulticast: send } as never, 'marco', 'p1', { ...item, source: 'framelab' });
    expect(send).toHaveBeenCalledTimes(1);
  });
});

