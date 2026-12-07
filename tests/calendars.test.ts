import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { initializeApp, deleteApp } from '../functions/node_modules/firebase-admin/lib/app/index.js';
import { getFirestore } from '../functions/node_modules/firebase-admin/lib/firestore/index.js';
import { calendarForToken, feedItemsFor, rotateFeedToken } from '../functions/src/feed';
import { notifyNewItem } from '../functions/src/newItems';
import { parseIcs, parseWhen } from '../src/lib/icsImport';

process.env.FIRESTORE_EMULATOR_HOST ??= '127.0.0.1:8080';
const app = initializeApp({ projectId: 'demo-agendly' }, 'calendars-test');
const db = getFirestore(app);
afterAll(() => deleteApp(app));

const TZ = 'Europe/Rome';
const cal = (...events: string[]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...events.flatMap((e) => ['BEGIN:VEVENT', ...e.trim().split('\n').map((l) => l.trim()), 'END:VEVENT']), 'END:VCALENDAR'].join('\r\n');

describe('importazione .ics', () => {
  it('orari: UTC, altro fuso e fuso locale finiscono nell’ora italiana', () => {
    expect(parseWhen('20261210T090000Z', {}, TZ)).toEqual({ date: '2026-12-10', time: '10:00' });
    expect(parseWhen('20261210T090000', { TZID: 'America/New_York' }, TZ)).toEqual({ date: '2026-12-10', time: '15:00' });
    expect(parseWhen('20261210T090000', { TZID: 'Europe/Rome' }, TZ)).toEqual({ date: '2026-12-10', time: '09:00' });
    expect(parseWhen('20261210T090000', { TZID: 'W. Europe Standard Time' }, TZ)).toEqual({ date: '2026-12-10', time: '09:00' });
    expect(parseWhen('20261210', { VALUE: 'DATE' }, TZ)).toEqual({ date: '2026-12-10', time: null });
  });

  it('eventi singoli, giornata intera su più giorni, testo con escape e righe spezzate', () => {
    const r = parseIcs(
      cal(
        `UID:a1@google.com
         DTSTART;TZID=Europe/Rome:20261215T143000
         DTEND;TZID=Europe/Rome:20261215T153000
         SUMMARY:Riunione\\, budget
         DESCRIPTION:Riga uno\\nRiga due
         LOCATION:Via Roma 1`,
        `UID:a2
         DTSTART;VALUE=DATE:20261224
         DTEND;VALUE=DATE:20261227
         SUMMARY:Vacanze`,
        `UID:old
         DTSTART:20200101T100000Z
         SUMMARY:Vecchio`,
        `UID:x
         DTSTART:20261220T100000Z
         STATUS:CANCELLED
         SUMMARY:Annullato`,
      ).replace('SUMMARY:Riunione\\, budget', 'SUMMARY:Riunione\\, bud\r\n get'),
      TZ,
      '2026-12-07',
      '2025-12-07',
    );
    expect(r.skipped).toBe(2);
    expect(r.events).toHaveLength(2);
    const [a, b] = r.events;
    expect(a.sourceUid).toBe('a1@google.com');
    expect(a.input).toMatchObject({ title: 'Riunione, budget', date: '2026-12-15', time: '14:30', endTime: '15:30', endDate: null, recurrence: 'none', reminderMinutes: null });
    expect(a.input.description).toBe('Riga uno\nRiga due\n\nLuogo: Via Roma 1');
    expect(b.input).toMatchObject({ title: 'Vacanze', date: '2026-12-24', time: null, endDate: '2026-12-26' });
  });

  it('ricorrenze: giorni della settimana, ogni N, COUNT, EXDATE, occorrenze modificate; le altre diventano singole', () => {
    const r = parseIcs(
      cal(
        `UID:corso
         DTSTART;TZID=Europe/Rome:20261005T183000
         RRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,WE
         EXDATE;TZID=Europe/Rome:20261209T183000
         SUMMARY:Corso`,
        `UID:corso
         RECURRENCE-ID;TZID=Europe/Rome:20261214T183000
         DTSTART;TZID=Europe/Rome:20261214T200000
         SUMMARY:Corso (spostato)`,
        `UID:pill
         DTSTART;VALUE=DATE:20261201
         RRULE:FREQ=DAILY;INTERVAL=2;COUNT=5
         SUMMARY:Pastiglia`,
        `UID:compl
         DTSTART;VALUE=DATE:19900312
         RRULE:FREQ=YEARLY
         SUMMARY:Compleanno`,
        `UID:strano
         DTSTART:20261208T090000Z
         RRULE:FREQ=MONTHLY;BYDAY=2TU
         SUMMARY:Secondo martedì`,
      ),
      TZ,
      '2026-12-07',
      '2025-12-07',
    );
    const by = Object.fromEntries(r.events.map((e) => [e.sourceUid, e]));
    expect(by.corso.input).toMatchObject({ recurrence: 'weekly', repeatDays: [1, 3], date: '2026-12-07' });
    expect(by.corso.anchorDate).toBe('2026-10-05');
    expect(by.corso.skipDates).toEqual(['2026-12-09', '2026-12-14']);
    expect(by['corso#2026-12-14'].input).toMatchObject({ title: 'Corso (spostato)', time: '20:00', recurrence: 'none' });
    // 1, 3, 5, 7, 9 dicembre: l'ultima è il 9
    expect(by.pill.input).toMatchObject({ recurrence: 'daily', repeatEvery: 2, repeatUntil: '2026-12-09', date: '2026-12-07' });
    expect(by.compl.input).toMatchObject({ recurrence: 'yearly', date: '2027-03-12' });
    expect(by.strano.input.recurrence).toBe('none');
    expect(r.simplified).toBe(1);
  });
});

describe('feed iCal', () => {
  beforeEach(async () => {
    await fetch('http://127.0.0.1:8080/emulator/v1/projects/demo-agendly/databases/(default)/documents', { method: 'DELETE' });
    const it = (title: string, over: Record<string, unknown> = {}) => ({ title, date: '2026-12-10', time: '10:00', timezone: TZ, recurrence: 'none', status: 'da_fare', ...over });
    await db.doc('users/dino/items/p1').set(it('Medico'));
    await db.doc('users/dino/items/old').set(it('Vecchio', { date: '2025-01-01' }));
    await db.doc('agendas/srl').set({ name: 'Rossi Srl', kind: 'lavoro', members: ['tito', 'dino', 'dora'], admins: ['tito'] });
    await db.doc('agendas/srl/items/w1').set(it('Cantiere', { assignees: ['dino'], visibility: 'assegnati' }));
    await db.doc('agendas/srl/items/w2').set(it('Ferie Dora', { assignees: ['dora'], visibility: 'assegnati' }));
    await db.doc('agendas/srl/items/w3').set(it('Riunione', { assignees: ['tito'], visibility: 'team' }));
    await db.doc('agendas/casa').set({ name: 'Casa', kind: 'casa', members: ['dino', 'fede'] });
    await db.doc('agendas/casa/items/c1').set(it('Cena', { recurrence: 'weekly', date: '2024-01-05' }));
  });

  it('contiene solo quello che l’utente può vedere, con le stesse regole dell’app', async () => {
    const titles = (await feedItemsFor(db, 'dino', new Date('2026-12-07T10:00:00Z'))).map((i) => i.title).sort();
    expect(titles).toEqual(['Cantiere', 'Cena', 'Medico', 'Riunione']);
    const tito = (await feedItemsFor(db, 'tito', new Date('2026-12-07T10:00:00Z'))).map((i) => i.title).sort();
    expect(tito).toEqual(['Cantiere', 'Ferie Dora', 'Riunione']);
  });

  it('link segreto: un nuovo link revoca il vecchio, quello disattivato non risponde', async () => {
    const t1 = await rotateFeedToken(db, 'dino', true);
    const ics = await calendarForToken(db, t1!);
    expect(ics).toContain('SUMMARY:Cantiere [Rossi Srl]');
    expect(ics).toContain('REFRESH-INTERVAL;VALUE=DURATION:PT1H');
    const t2 = await rotateFeedToken(db, 'dino', true);
    expect(await calendarForToken(db, t1!)).toBeNull();
    expect(await calendarForToken(db, t2!)).not.toBeNull();
    expect(await rotateFeedToken(db, 'dino', false)).toBeNull();
    expect(await calendarForToken(db, t2!)).toBeNull();
    expect(await calendarForToken(db, '../../etc')).toBeNull();
  });

  it('gli impegni importati non mandano l’avviso “nuovo impegno”', async () => {
    const send = vi.fn();
    expect(await notifyNewItem(db, { sendEachForMulticast: send } as never, 'casa', 'i9', { title: 'X', date: '2026-12-10', time: null, timezone: TZ, createdBy: 'dino', sourceUid: 'abc' })).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });
});
