import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { initializeApp, deleteApp } from '../functions/node_modules/firebase-admin/lib/app/index.js';
import { getFirestore, Timestamp } from '../functions/node_modules/firebase-admin/lib/firestore/index.js';
import { buildChangeMessage, changeRecipients, changeToNotify, notifyItemChanged, notifyItemDeleted, notifyNewComment, deleteComments, type SharedItem } from '../functions/src/changes';
import { searchItems, normalize } from '../src/lib/search';
import type { Item } from '../src/lib/types';

process.env.FIRESTORE_EMULATOR_HOST ??= '127.0.0.1:8080';
const app = initializeApp({ projectId: 'demo-agendly' }, 'changes-test');
const db = getFirestore(app);

const base: SharedItem = {
  title: 'Cena dai nonni',
  date: '2026-12-12',
  time: '20:00',
  timezone: 'Europe/Rome',
  startAt: Timestamp.fromDate(new Date('2026-12-12T19:00:00Z')),
  createdBy: 'anna',
};
const at = (ms: number) => Timestamp.fromMillis(ms);
const okSend = () => vi.fn(async ({ tokens }: { tokens: string[] }) => ({ successCount: tokens.length, responses: tokens.map(() => ({ success: true })) }));

beforeEach(async () => {
  await fetch('http://127.0.0.1:8080/emulator/v1/projects/demo-agendly/databases/(default)/documents', { method: 'DELETE' });
});
afterAll(() => deleteApp(app));

describe('quando avvisare di una modifica', () => {
  it('solo modifiche vere firmate da una persona, una volta per scrittura', () => {
    const edit = { by: 'bob', name: 'Bob', kind: 'modifica' as const, fields: ['orario'], at: at(1000) };
    expect(changeToNotify(base, { ...base, lastEdit: edit })?.by).toBe('bob');
    // stessa firma (es. il server aggiorna remindAt): niente secondo avviso
    expect(changeToNotify({ ...base, lastEdit: edit }, { ...base, lastEdit: edit })).toBeNull();
    // cambio di stato o completamento di una ricorrenza: niente avviso
    expect(changeToNotify(base, { ...base, lastEdit: { ...edit, kind: 'stato', fields: [] } })).toBeNull();
    // senza firma (scritture vecchie o del server): niente avviso
    expect(changeToNotify(base, { ...base, time: '21:00' })).toBeNull();
    // la firma "eliminato" la gestisce il trigger di eliminazione
    expect(changeToNotify(base, { ...base, lastEdit: { ...edit, kind: 'eliminato' } })).toBeNull();
  });

  it('destinatari: chi vedeva l’impegno prima o dopo, tranne chi l’ha modificato', () => {
    const work = { kind: 'lavoro', members: ['tito', 'dino', 'dora'], admins: ['tito'] };
    const before = { ...base, assignees: ['dino'], visibility: 'assegnati' as const };
    const after = { ...base, assignees: ['dora'], visibility: 'assegnati' as const };
    // il titolare riassegna da dino a dora: lo sanno entrambi
    expect(changeRecipients(work, before, after, 'tito').sort()).toEqual(['dino', 'dora']);
    expect(changeRecipients({ members: ['anna', 'bob'] }, base, base, 'bob')).toEqual(['anna']);
  });

  it('testo dell’avviso', () => {
    const m = buildChangeMessage('i1', base, { by: 'bob', name: 'Bob', kind: 'modifica', fields: ['data', 'orario'] }, 'Famiglia', 'anna');
    expect(m.title).toBe('Impegno modificato · Cena dai nonni');
    expect(m.body).toContain("Bob ha cambiato la data e l'orario in Famiglia");
    expect(m.body).toContain('Sabato 12 dicembre, 20:00');
    const s = buildChangeMessage('i1', base, { by: 'bob', name: 'Bob', kind: 'saltato', date: '2026-12-19' }, undefined, 'anna');
    expect(s.body).toBe("Bob ha annullato l'impegno di sabato 19 dicembre");
    const d = buildChangeMessage('i1', base, { by: 'bob', kind: 'eliminato' }, 'Famiglia', 'anna');
    expect(d.title).toBe('Impegno eliminato · Cena dai nonni');
    expect(d.itemId).toBe('');
  });
});

describe('invio degli avvisi', () => {
  beforeEach(async () => {
    await db.doc('agendas/fam').set({ name: 'Famiglia', ownerId: 'anna', members: ['anna', 'bob', 'carlo'], inviteCode: 'x' });
    await db.doc('users/anna/fcmTokens/ta').set({ token: 'ta' });
    await db.doc('users/bob/fcmTokens/tb').set({ token: 'tb' });
    await db.doc('users/carlo/fcmTokens/tc').set({ token: 'tc' });
  });

  it('modifica: tutti tranne chi ha modificato, priorità normale', async () => {
    const send = okSend();
    const after = { ...base, time: '21:00', lastEdit: { by: 'bob', name: 'Bob', kind: 'modifica' as const, fields: ['orario'], at: at(5) } };
    const r = await notifyItemChanged(db, { sendEachForMulticast: send } as never, 'fam', 'i1', base, after);
    expect(r?.recipients.sort()).toEqual(['anna', 'carlo']);
    expect(send).toHaveBeenCalledTimes(2);
    const call = send.mock.calls[0][0] as unknown as { data: Record<string, string>; webpush: { headers: Record<string, string> } };
    expect(call.data.kind).toBe('modifica');
    expect(call.webpush.headers.Urgency).toBe('normal');
  });

  it('eliminazione: avvisa solo se firmata, poi i commenti spariscono', async () => {
    await db.doc('agendas/fam/items/i1/commenti/c1').set({ by: 'anna', name: 'Anna', text: 'Porto il dolce' });
    const send = okSend();
    expect(await notifyItemDeleted(db, { sendEachForMulticast: send } as never, 'fam', 'i1', base)).toBeNull();
    const r = await notifyItemDeleted(db, { sendEachForMulticast: send } as never, 'fam', 'i1', { ...base, lastEdit: { by: 'carlo', kind: 'eliminato' } });
    expect(r?.recipients.sort()).toEqual(['anna', 'bob']);
    await deleteComments(db, 'fam', 'i1');
    expect((await db.collection('agendas/fam/items/i1/commenti').get()).size).toBe(0);
  });

  it('commento: avviso a chi vede l’impegno tranne chi ha scritto', async () => {
    await db.doc('agendas/fam/items/i1').set(base);
    const send = okSend();
    const r = await notifyNewComment(db, { sendEachForMulticast: send } as never, 'fam', 'i1', { by: 'carlo', name: 'Carlo', text: 'Arrivo alle 20:30' });
    expect(r?.recipients.sort()).toEqual(['anna', 'bob']);
    const data = (send.mock.calls[0][0] as unknown as { data: Record<string, string> }).data;
    expect(data.title).toBe('Carlo ha commentato · Cena dai nonni');
    expect(data.body).toContain('Arrivo alle 20:30');
  });
});

describe('ricerca', () => {
  const mk = (id: string, title: string, date: string, over: Partial<Item> = {}) =>
    ({ id, title, description: '', date, category: 'altro', recurrence: 'none', agendaId: null, ...over }) as Item;
  const items = [
    mk('a', 'Dentista Luca', '2026-11-02'),
    mk('b', 'Dentista Marta', '2026-12-20'),
    mk('c', 'Riunione', '2026-12-10', { description: 'Portare il preventivo del dentista' }),
    mk('d', 'Città della scienza', '2026-12-30', { agendaId: 'fam' }),
  ];
  const name = (id: string | null) => (id === 'fam' ? 'Famiglia Rossi' : null);

  it('ignora maiuscole e accenti', () => {
    expect(normalize('Città PERCHÉ')).toBe('citta perche');
    expect(searchItems(items, 'citta', name, '2026-12-07').map((h) => h.item.id)).toEqual(['d']);
  });
  it('titolo prima delle note, prossimi prima dei passati, tutte le parole', () => {
    expect(searchItems(items, 'dentista', name, '2026-12-07').map((h) => h.item.id)).toEqual(['b', 'a', 'c']);
    expect(searchItems(items, 'dentista marta', name, '2026-12-07').map((h) => h.item.id)).toEqual(['b']);
    expect(searchItems(items, 'rossi', name, '2026-12-07').map((h) => h.item.id)).toEqual(['d']);
    expect(searchItems(items, '  ', name, '2026-12-07')).toEqual([]);
  });
});
