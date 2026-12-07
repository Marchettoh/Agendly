import { doc, onSnapshot, type Timestamp } from 'firebase/firestore';
import { getCallable, getFirebase } from './firebase';
import type { Interval, Plan } from './plans';

/** Documento entitlements/{uid}, scritto solo dal server (webhook Stripe). */
export interface Entitlements {
  plan: Plan;
  status: string;
  interval: Interval | null;
  currentPeriodEnd: Timestamp | null;
  cancelAtPeriodEnd: boolean;
  trialEnd: Timestamp | null;
  stripeCustomerId?: string;
  extraSeats?: number;
  trialUsed?: boolean;
}

export const FREE_ENTITLEMENTS: Entitlements = { plan: 'gratis', status: 'none', interval: null, currentPeriodEnd: null, cancelAtPeriodEnd: false, trialEnd: null };

export function subscribeEntitlements(uid: string, cb: (e: Entitlements) => void) {
  return onSnapshot(
    doc(getFirebase().db, 'entitlements', uid),
    (s) => cb(s.exists() ? { ...FREE_ENTITLEMENTS, ...(s.data() as Partial<Entitlements>) } : FREE_ENTITLEMENTS),
    () => cb(FREE_ENTITLEMENTS),
  );
}

/** config/billing.enforce: true quando i limiti dei piani sono attivi (dopo il lancio). */
export function subscribeBillingEnforced(cb: (enforced: boolean) => void) {
  return onSnapshot(
    doc(getFirebase().db, 'config', 'billing'),
    (s) => cb(s.get('enforce') === true),
    () => cb(false),
  );
}

export async function startCheckout(plan: Exclude<Plan, 'gratis'>, interval: Interval): Promise<void> {
  const call = await getCallable<{ plan: string; interval: string }, { url: string }>('createCheckoutSession');
  const { data } = await call({ plan, interval });
  window.location.assign(data.url);
}

export async function openBillingPortal(): Promise<void> {
  const call = await getCallable<void, { url: string }>('createPortalSession');
  const { data } = await call();
  window.location.assign(data.url);
}
