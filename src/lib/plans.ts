/**
 * Piani di Agendly lato app: nomi, prezzi mostrati e limiti.
 * Devono restare allineati a billing/src/plans.ts, a firestore.rules (memberLimit) e al sito (#prezzi).
 */
export type Plan = 'gratis' | 'famiglia' | 'lavoro';
export type Interval = 'mese' | 'anno';

export interface PlanInfo {
  id: Plan;
  name: string;
  tagline: string;
  price: Record<Interval, string>;
  vat: string;
  features: string[];
}

export const PLANS: PlanInfo[] = [
  {
    id: 'gratis',
    name: 'Gratis',
    tagline: 'Per provare e per chi è da solo',
    price: { mese: '0 €', anno: '0 €' },
    vat: 'per sempre',
    features: ['Agenda personale privata', '1 spazio Casa fino a 4 persone', '1 spazio Lavoro fino a 3 persone', '1 promemoria per impegno', 'Storico degli ultimi 12 mesi'],
  },
  {
    id: 'famiglia',
    name: 'Famiglia',
    tagline: 'Per tutta la casa, un solo abbonamento',
    price: { mese: '2,99 € al mese', anno: '24,99 € all’anno' },
    vat: 'IVA inclusa',
    features: ['Tutto quello che c’è nel piano Gratis', 'Spazi Casa illimitati, persone illimitate', 'Più promemoria per ogni impegno', 'Storico illimitato', 'Prova gratuita di 30 giorni'],
  },
  {
    id: 'lavoro',
    name: 'Lavoro',
    tagline: 'Per negozi, studi e piccole aziende',
    price: { mese: '9 € al mese', anno: '90 € all’anno' },
    vat: '+ IVA · fino a 10 persone, poi 1 € al mese per persona',
    features: ['Ruoli titolare e dipendente', 'Impegni assegnati e avvisi al team', 'Più promemoria e storico illimitato', 'Piano Famiglia incluso per il titolare', 'Prova gratuita di 30 giorni'],
  },
];

export const planName = (p: Plan) => PLANS.find((x) => x.id === p)?.name ?? 'Gratis';

/** Persone ammesse in uno spazio (stessi valori di memberLimit in firestore.rules). */
export function memberLimit(plan: Plan, kind: 'casa' | 'lavoro'): number {
  if (kind === 'lavoro') return plan === 'lavoro' ? 100 : 3;
  return plan === 'gratis' ? 4 : 50;
}

/** Spazi che si possono fondare per tipo (stessi valori di billing/src/plans.ts). */
export function spaceLimit(plan: Plan, kind: 'casa' | 'lavoro'): number {
  if (kind === 'casa') return plan === 'gratis' ? 1 : Infinity;
  return plan === 'lavoro' ? Infinity : 1;
}

/** Promemoria per impegno. */
export const reminderLimit = (plan: Plan) => (plan === 'gratis' ? 1 : 5);

/** Mesi di storico consultabili (Infinity = tutto). */
export const historyMonths = (plan: Plan) => (plan === 'gratis' ? 12 : Infinity);

/** Pagamenti attivi nell'app: si accendono al lancio con VITE_BILLING_ENABLED=true. */
export const billingEnabled = import.meta.env.VITE_BILLING_ENABLED === 'true';
