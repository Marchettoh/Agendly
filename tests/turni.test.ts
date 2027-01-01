import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gridFromOcr, headerInfo, parseGrid, resolveDay, shiftPlace, shiftsInCell, shiftToInput, type OcrWord } from '../src/lib/turni';

const PLACES = ['Gastronomia', 'Rhio'];
const ocr = JSON.parse(readFileSync(new URL('./fixtures/turni-ocr.json', import.meta.url), 'utf8')) as Record<string, OcrWord[][]>;
const TODAY = '2026-12-11';

const fmt = (r: ReturnType<typeof parseGrid>) => r.shifts.map((s) => `${s.date} ${s.start}-${s.end}${s.place ? ` ${shiftPlace(s, '?')}` : ''}`);

describe('turni: celle', () => {
  it('trova orario e luogo scritti nella cella', () => {
    expect(shiftsInCell('MARCO 18:00-21:00', 'Marco', PLACES)).toEqual([{ start: '18:00', end: '21:00', place: null }]);
    expect(shiftsInCell('MARCO 17:00-21:00 GASTR e', 'marco', PLACES)).toEqual([{ start: '17:00', end: '21:00', place: 'Gastronomia' }]);
    expect(shiftsInCell('MARCO 21.00-22:00 RHIO', 'MARCO', PLACES)).toEqual([{ start: '21:00', end: '22:00', place: 'Rhio' }]);
    expect(shiftsInCell('MARCO DA RHIO 18:00-22:00', 'MARCO', PLACES)).toEqual([{ start: '18:00', end: '22:00', place: 'Rhio', joins: true }]);
  });

  it('"DA RHIO" vuol dire che il turno inizia nel luogo scelto e finisce da Rhio', () => {
    expect(shiftPlace({ place: 'Rhio', joins: true }, 'Gastronomia')).toBe('Gastronomia + Rhio');
    expect(shiftPlace({ place: 'Rhio', joins: true }, 'Rhio')).toBe('Rhio');
    expect(shiftPlace({ place: 'Rhio' }, 'Gastronomia')).toBe('Rhio');
    expect(shiftPlace({ place: null }, 'Gastronomia')).toBe('Gastronomia');
  });

  it('ignora i colleghi e le celle chiuse', () => {
    expect(shiftsInCell('ROMINA 17:00-21:30', 'MARCO', PLACES)).toEqual([]);
    expect(shiftsInCell('CHIUSO', 'MARCO', PLACES)).toEqual([]);
    expect(shiftsInCell('ROMINA 17:00-21:30 MARCO 18:00-21:00', 'MARCO', PLACES)).toEqual([{ start: '18:00', end: '21:00', place: null }]);
    expect(shiftsInCell('MARCO 18:00-21:00 ROMINA 10:00-12:00', 'MARCO', PLACES)).toEqual([{ start: '18:00', end: '21:00', place: null }]);
    // "MARCELLO" non è "MARCO"
    expect(shiftsInCell('MARCELLO 18:00-21:00', 'MARCO', PLACES)).toEqual([]);
  });
});

describe('turni: date senza anno', () => {
  it('sceglie la data più vicina con quel giorno della settimana', () => {
    expect(resolveDay(headerInfo('LUN 14')!, TODAY)).toBe('2026-12-14');
    expect(resolveDay(headerInfo('LUN 11')!, TODAY)).toBe('2027-01-11');
    expect(resolveDay(headerInfo('DOM 03 GENNAIO')!, TODAY)).toBe('2027-01-03');
    expect(headerInfo('MARCO 10:30-15:00')).toBeNull();
  });
});

describe('turni: screenshot dei fogli orari', () => {
  const parse = (k: string) => parseGrid(gridFromOcr(ocr[k]), 'MARCO', PLACES, TODAY);

  it('settimana del 14 dicembre', () => {
    expect(fmt(parse('settimana-14-dic'))).toEqual([
      '2026-12-14 18:00-21:00',
      '2026-12-15 10:30-15:00',
      '2026-12-15 18:00-21:00',
      '2026-12-16 18:00-21:00',
      '2026-12-17 18:00-21:00',
      '2026-12-18 17:00-21:30',
      '2026-12-19 10:30-15:00',
      '2026-12-19 17:00-21:30',
    ]);
  });

  it('un giorno non letto nell\'intestazione si ricava dalla posizione', () => {
    // Nel browser l'OCR ha letto "EN18" al posto di "VEN 18": il venerdì non deve finire nel giovedì
    const lines = ocr['settimana-14-dic'].map((l) => [...l]);
    const head = lines.findIndex((l) => l.some((w) => w.text === 'VEN'));
    const v = lines[head].findIndex((w) => w.text === 'VEN');
    lines[head].splice(v, 2, { text: 'EN18', x0: lines[head][v].x0 + 16, x1: lines[head][v + 1].x1 });
    const dom = lines[head].findIndex((w) => w.text === 'DOM');
    lines[head].splice(dom, 2);
    expect(fmt(parseGrid(gridFromOcr(lines), 'MARCO', PLACES, TODAY))).toEqual(fmt(parse('settimana-14-dic')));
  });

  it('settimana di Natale: niente turni nei giorni chiusi', () => {
    expect(fmt(parse('settimana-21-dic'))).toEqual([
      '2026-12-21 18:00-21:00',
      '2026-12-22 18:00-21:00',
      '2026-12-23 18:00-21:00',
      '2026-12-24 17:00-21:30',
      '2026-12-26 17:00-21:30',
    ]);
  });

  it('settimana di Capodanno: il luogo scritto nella cella vince', () => {
    expect(fmt(parse('settimana-28-dic'))).toEqual([
      '2026-12-28 18:00-21:00',
      '2026-12-30 18:00-21:00',
      '2026-12-31 17:00-21:00 Gastronomia',
      '2026-12-31 21:00-22:00 Rhio',
      '2027-01-01 17:00-21:30',
      '2027-01-02 10:30-15:00',
      '2027-01-02 17:00-21:30',
      '2027-01-03 18:00-22:00 ? + Rhio',
    ]);
  });

  it('settimane di gennaio', () => {
    expect(fmt(parse('settimana-04-gen'))).toEqual([
      '2027-01-04 18:00-21:00',
      '2027-01-05 18:00-21:00',
      '2027-01-06 10:30-15:00',
      '2027-01-06 18:00-21:00',
      '2027-01-07 18:00-21:00',
      '2027-01-08 17:00-21:30',
      '2027-01-09 10:30-15:00',
      '2027-01-09 17:00-21:30',
    ]);
    expect(fmt(parse('settimana-11-gen'))).toEqual([
      '2027-01-11 18:00-21:00',
      '2027-01-12 18:00-21:00',
      '2027-01-13 18:00-21:00',
      '2027-01-14 18:00-21:00',
      '2027-01-15 17:00-21:30',
      '2027-01-16 10:30-15:00',
      '2027-01-16 17:00-21:30',
    ]);
  });
});

describe('turni: file Excel', () => {
  it('legge intestazioni testuali o date vere e più settimane nello stesso foglio', () => {
    const rows = [
      [null, 'LUN 14', 'MART 15', 'MERC 16', 'GIO 17', 'VEN 18', 'SAB 19', 'DOM 20'],
      [null, 'REBECCA 10:30-15:00', 'MARCO 10:30-15:00', null, null, null, 'MARCO 10:30-15:00'],
      [null, 'MARCO 18:00-21:00', null, null, null, 'MARCO 17:00-21:30'],
      [],
      [null, new Date(Date.UTC(2026, 11, 21)), new Date(Date.UTC(2026, 11, 22)), new Date(Date.UTC(2026, 11, 23))],
      [null, null, 'MARCO 18-21 RHIO'],
    ];
    expect(fmt(parseGrid(rows, 'Marco', PLACES, TODAY))).toEqual([
      '2026-12-14 18:00-21:00',
      '2026-12-15 10:30-15:00',
      '2026-12-18 17:00-21:30',
      '2026-12-19 10:30-15:00',
      '2026-12-22 18:00-21:00 Rhio',
    ]);
  });
});

describe('turni: impegno creato', () => {
  it('è un evento di lavoro con titolo del luogo e fine dopo mezzanotte', () => {
    const input = shiftToInput({ id: 'x', date: '2026-12-31', start: '21:00', end: '00:30', place: null, raw: 'MARCO 21-00:30' }, 'Rhio', 60);
    expect(input).toMatchObject({ title: 'Turno Rhio', category: 'lavoro', date: '2026-12-31', time: '21:00', endDate: '2027-01-01', endTime: '00:30', reminderMinutes: 60 });
  });
});
