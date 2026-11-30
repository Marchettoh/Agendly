import { describe, expect, it } from 'vitest';
import { canDeleteItem, canEditItem, concernsMe, filterByScope, isTitolare, itemScope, roleOf, spaceKind } from '../src/lib/spaces';
import type { Agenda, Item } from '../src/lib/types';

const work: Agenda = { id: 'srl', name: 'Rossi Srl', kind: 'lavoro', ownerId: 'tito', admins: ['tito'], members: ['tito', 'dino', 'dora'], memberNames: {}, inviteCode: 'x' };
const home: Agenda = { id: 'casa', name: 'Casa', ownerId: 'dino', members: ['dino', 'fede'], memberNames: {}, inviteCode: 'y' };
const agendas = new Map([work, home].map((a) => [a.id, a]));
const agendaOf = (id: string | null) => (id ? agendas.get(id) : undefined);

const it0 = (over: Partial<Item>): Item => ({ id: 'i', agendaId: null, category: 'personale', ...over }) as Item;

describe('spazi Casa e Lavoro (client)', () => {
  it('le agende senza tipo sono di Casa', () => {
    expect(spaceKind(home)).toBe('casa');
    expect(spaceKind(work)).toBe('lavoro');
  });

  it('ruoli', () => {
    expect(isTitolare(work, 'tito')).toBe(true);
    expect(isTitolare(work, 'dino')).toBe(false);
    expect(isTitolare(home, 'dino')).toBe(false);
    expect(roleOf(work, 'dino')).toBe('dipendente');
    expect(roleOf(home, 'fede')).toBe('familiare');
  });

  it('contesto degli impegni e filtro', () => {
    const w = it0({ id: 'w', agendaId: 'srl', category: 'altro' });
    const h = it0({ id: 'h', agendaId: 'casa', category: 'lavoro' });
    const pw = it0({ id: 'pw', category: 'lavoro' });
    const pp = it0({ id: 'pp', category: 'salute' });
    expect(itemScope(w, work)).toBe('lavoro');
    expect(itemScope(h, home)).toBe('casa');
    expect(itemScope(pw, undefined)).toBe('lavoro');
    expect(filterByScope([w, h, pw, pp], 'lavoro', agendaOf).map((i) => i.id)).toEqual(['w', 'pw']);
    expect(filterByScope([w, h, pw, pp], 'casa', agendaOf).map((i) => i.id)).toEqual(['h', 'pp']);
    expect(filterByScope([w, h, pw, pp], 'tutto', agendaOf)).toHaveLength(4);
  });

  it('permessi allineati alle regole Firestore', () => {
    const mine = it0({ agendaId: 'srl', assignees: ['dino'], visibility: 'assegnati', createdBy: 'dino' });
    const assigned = it0({ agendaId: 'srl', assignees: ['dino'], visibility: 'assegnati', createdBy: 'tito' });
    const team = it0({ agendaId: 'srl', assignees: ['tito'], visibility: 'team', createdBy: 'tito' });
    expect(canEditItem(mine, work, 'dino')).toBe(true);
    expect(canDeleteItem(mine, work, 'dino')).toBe(true);
    expect(canEditItem(assigned, work, 'dino')).toBe(true);
    expect(canDeleteItem(assigned, work, 'dino')).toBe(false);
    expect(canEditItem(team, work, 'dino')).toBe(false);
    expect(canEditItem(assigned, work, 'dora')).toBe(false);
    expect(canEditItem(team, work, 'tito')).toBe(true);
    expect(canEditItem(it0({ agendaId: 'casa' }), home, 'fede')).toBe(true);
  });

  it('nell’agenda unificata del titolare compaiono solo i suoi impegni e quelli del team', () => {
    expect(concernsMe(it0({ assignees: ['dino'], visibility: 'assegnati' }), 'tito')).toBe(false);
    expect(concernsMe(it0({ assignees: ['dino'], visibility: 'team' }), 'tito')).toBe(true);
    expect(concernsMe(it0({ assignees: ['tito', 'dino'], visibility: 'assegnati' }), 'tito')).toBe(true);
  });
});
