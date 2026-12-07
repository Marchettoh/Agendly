import { describe, expect, it } from 'vitest';
import { entitlementsFrom, extraSeatsNeeded, foundersOfferActive, spaceLimit, type PriceIds } from '../billing/src/plans';

const prices: PriceIds = { famigliaMese: 'p_fm', famigliaAnno: 'p_fa', lavoroMese: 'p_lm', lavoroAnno: 'p_la', postoMese: 'p_pm', postoAnno: 'p_pa' };
const sub = (status: string, items: { price: string; quantity?: number }[], extra: Partial<{ trial_end: number | null; cancel_at_period_end: boolean }> = {}) => ({
  id: `sub_${status}_${items[0].price}`,
  status,
  cancel_at_period_end: false,
  trial_end: null,
  ...extra,
  items: { data: items.map((i) => ({ price: { id: i.price }, quantity: i.quantity ?? 1, current_period_end: 1_800_000_000 })) },
});

describe('piani e abbonamenti', () => {
  it('senza abbonamenti attivi il piano è Gratis', () => {
    expect(entitlementsFrom(prices, []).plan).toBe('gratis');
    expect(entitlementsFrom(prices, [sub('canceled', [{ price: 'p_fm' }])]).plan).toBe('gratis');
    expect(entitlementsFrom(prices, [sub('incomplete_expired', [{ price: 'p_lm' }])]).plan).toBe('gratis');
  });

  it('riconosce piano, periodicità, prova e disdetta', () => {
    const e = entitlementsFrom(prices, [sub('trialing', [{ price: 'p_fa' }], { trial_end: 1_790_000_000, cancel_at_period_end: true })]);
    expect(e).toMatchObject({ plan: 'famiglia', interval: 'anno', status: 'trialing', cancelAtPeriodEnd: true, trialEnd: 1_790_000_000_000, currentPeriodEnd: 1_800_000_000_000 });
  });

  it('con due abbonamenti vince Lavoro, e conta i posti extra', () => {
    const e = entitlementsFrom(prices, [sub('active', [{ price: 'p_fm' }]), sub('past_due', [{ price: 'p_lm' }, { price: 'p_pm', quantity: 3 }])]);
    expect(e.plan).toBe('lavoro');
    expect(e.extraSeats).toBe(3);
  });

  it('posti extra: persone distinte oltre le 10 incluse', () => {
    const people = (n: number, p = 'u') => Array.from({ length: n }, (_, i) => `${p}${i}`);
    expect(extraSeatsNeeded([people(8)])).toBe(0);
    expect(extraSeatsNeeded([people(12)])).toBe(2);
    expect(extraSeatsNeeded([people(8), people(8)])).toBe(0);
    expect(extraSeatsNeeded([people(8), people(5, 'x')])).toBe(3);
  });

  it('limiti sugli spazi fondati', () => {
    expect(spaceLimit('gratis', 'casa')).toBe(1);
    expect(spaceLimit('famiglia', 'casa')).toBe(Infinity);
    expect(spaceLimit('famiglia', 'lavoro')).toBe(1);
    expect(spaceLimit('lavoro', 'lavoro')).toBe(Infinity);
  });

  it('offerta fondatori fino alla data indicata', () => {
    expect(foundersOfferActive('2027-03-31', new Date('2027-03-31T20:00:00Z'))).toBe(true);
    expect(foundersOfferActive('2027-03-31', new Date('2027-04-01T09:00:00Z'))).toBe(false);
    expect(foundersOfferActive('', new Date())).toBe(false);
  });
});
