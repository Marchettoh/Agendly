/**
 * Piani di Agendly e calcolo dei diritti (entitlements) a partire da un abbonamento Stripe.
 * Logica pura, senza chiamate a Stripe o Firestore: è testata in tests/billing.test.ts.
 * I limiti devono restare allineati a src/lib/plans.ts (app) e a firestore.rules.
 */

export type Plan = 'gratis' | 'famiglia' | 'lavoro';
export type Interval = 'mese' | 'anno';

/** Persone incluse nel piano Lavoro; oltre si paga un posto in più per persona. */
export const LAVORO_INCLUDED_SEATS = 10;

export interface PriceIds {
  famigliaMese: string;
  famigliaAnno: string;
  lavoroMese: string;
  lavoroAnno: string;
  postoMese: string;
  postoAnno: string;
}

export function priceFor(prices: PriceIds, plan: Exclude<Plan, 'gratis'>, interval: Interval): string {
  if (plan === 'famiglia') return interval === 'anno' ? prices.famigliaAnno : prices.famigliaMese;
  return interval === 'anno' ? prices.lavoroAnno : prices.lavoroMese;
}

export function seatPriceFor(prices: PriceIds, interval: Interval): string {
  return interval === 'anno' ? prices.postoAnno : prices.postoMese;
}

/** Riconosce piano e periodicità da un prezzo Stripe. */
export function planOfPrice(prices: PriceIds, priceId: string): { plan: Exclude<Plan, 'gratis'>; interval: Interval } | null {
  switch (priceId) {
    case prices.famigliaMese:
      return { plan: 'famiglia', interval: 'mese' };
    case prices.famigliaAnno:
      return { plan: 'famiglia', interval: 'anno' };
    case prices.lavoroMese:
      return { plan: 'lavoro', interval: 'mese' };
    case prices.lavoroAnno:
      return { plan: 'lavoro', interval: 'anno' };
    default:
      return null;
  }
}

/** Stati Stripe in cui l'abbonamento dà ancora accesso al piano (past_due: Stripe sta ritentando il pagamento). */
const ACTIVE = new Set(['active', 'trialing', 'past_due']);

export interface SubscriptionLike {
  id: string;
  status: string;
  cancel_at_period_end: boolean;
  trial_end: number | null;
  items: { data: { price: { id: string }; quantity?: number | null; current_period_end: number }[] };
}

export interface Entitlements {
  plan: Plan;
  status: string;
  interval: Interval | null;
  /** Fine del periodo pagato (ms) */
  currentPeriodEnd: number | null;
  cancelAtPeriodEnd: boolean;
  trialEnd: number | null;
  subscriptionId: string | null;
  /** Posti extra pagati oltre a quelli inclusi nel piano Lavoro */
  extraSeats: number;
}

export const FREE: Entitlements = {
  plan: 'gratis',
  status: 'none',
  interval: null,
  currentPeriodEnd: null,
  cancelAtPeriodEnd: false,
  trialEnd: null,
  subscriptionId: null,
  extraSeats: 0,
};

const RANK: Record<Plan, number> = { gratis: 0, famiglia: 1, lavoro: 2 };

/** Diritti dell'utente: vince l'abbonamento attivo con il piano più alto (Lavoro include Famiglia). */
export function entitlementsFrom(prices: PriceIds, subscriptions: SubscriptionLike[]): Entitlements {
  let best: Entitlements = FREE;
  const seatPrices = new Set([prices.postoMese, prices.postoAnno]);
  for (const sub of subscriptions) {
    if (!ACTIVE.has(sub.status)) continue;
    const main = sub.items.data.map((i) => ({ item: i, info: planOfPrice(prices, i.price.id) })).find((x) => x.info);
    if (!main?.info) continue;
    const extraSeats = sub.items.data.filter((i) => seatPrices.has(i.price.id)).reduce((n, i) => n + (i.quantity ?? 0), 0);
    const candidate: Entitlements = {
      plan: main.info.plan,
      status: sub.status,
      interval: main.info.interval,
      currentPeriodEnd: main.item.current_period_end * 1000,
      cancelAtPeriodEnd: sub.cancel_at_period_end,
      trialEnd: sub.trial_end ? sub.trial_end * 1000 : null,
      subscriptionId: sub.id,
      extraSeats,
    };
    if (RANK[candidate.plan] > RANK[best.plan]) best = candidate;
  }
  return best;
}

/** Posti extra da fatturare: persone distinte negli spazi Lavoro del titolare oltre a quelle incluse. */
export function extraSeatsNeeded(lavoroMembers: string[][]): number {
  const people = new Set(lavoroMembers.flat());
  return Math.max(0, people.size - LAVORO_INCLUDED_SEATS);
}

/** Quanti spazi di ciascun tipo può fondare un utente con il piano dato (Infinity = senza limite). */
export function spaceLimit(plan: Plan, kind: 'casa' | 'lavoro'): number {
  if (kind === 'casa') return plan === 'gratis' ? 1 : Infinity;
  return plan === 'lavoro' ? Infinity : 1;
}

/** La prova gratuita spetta solo al primo abbonamento. */
export const TRIAL_DAYS = 30;

/** Offerta fondatori valida fino alla data indicata (YYYY-MM-DD, inclusa). */
export function foundersOfferActive(until: string, now = new Date()): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(until)) return false;
  return now.getTime() < new Date(`${until}T23:59:59+01:00`).getTime();
}
