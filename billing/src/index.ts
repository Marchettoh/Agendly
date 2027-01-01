/**
 * Abbonamenti di Agendly con Stripe.
 *
 * Codebase Cloud Functions separata ("billing" in firebase.json): richiede i segreti Stripe,
 * quindi si pubblica solo al lancio commerciale con `firebase deploy --only functions:billing`.
 * Finché non è pubblicata, l'app resta tutta gratuita e i limiti non sono applicati.
 *
 * - createCheckoutSession / createPortalSession: chiamate dall'app (pagina Piano e fatturazione)
 * - stripeWebhook: aggiorna entitlements/{uid} a ogni evento dell'abbonamento
 * - syncLavoroSeats: adegua i posti extra del piano Lavoro quando entrano o escono persone
 * - enforceSpaceLimits: elimina gli spazi creati oltre il limite del piano (l'app lo impedisce già)
 */
import { initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { defineSecret, defineString } from 'firebase-functions/params';
import { HttpsError, onCall, onRequest } from 'firebase-functions/v2/https';
import { onDocumentCreated, onDocumentWritten } from 'firebase-functions/v2/firestore';
import { logger } from 'firebase-functions';
import Stripe from 'stripe';
import {
  entitlementsFrom,
  extraSeatsNeeded,
  foundersOfferActive,
  priceFor,
  seatPriceFor,
  spaceLimit,
  TRIAL_DAYS,
  type Entitlements,
  type Interval,
  type Plan,
  type PriceIds,
} from './plans';

initializeApp();

const REGION = 'europe-west8';
const STRIPE_SECRET_KEY = defineSecret('STRIPE_SECRET_KEY');
const STRIPE_WEBHOOK_SECRET = defineSecret('STRIPE_WEBHOOK_SECRET');
const APP_URL = defineString('APP_URL', { default: 'https://agendly-372bf.web.app' });
const PRICE = {
  famigliaMese: defineString('STRIPE_PRICE_FAMIGLIA_MESE'),
  famigliaAnno: defineString('STRIPE_PRICE_FAMIGLIA_ANNO'),
  lavoroMese: defineString('STRIPE_PRICE_LAVORO_MESE'),
  lavoroAnno: defineString('STRIPE_PRICE_LAVORO_ANNO'),
  postoMese: defineString('STRIPE_PRICE_POSTO_MESE'),
  postoAnno: defineString('STRIPE_PRICE_POSTO_ANNO'),
};
/** Coupon Stripe "fondatori" (-50% per 12 mesi) e data fino a cui si applica. Vuoti = offerta spenta. */
const FOUNDERS_COUPON = defineString('STRIPE_COUPON_FONDATORI', { default: '' });
const FOUNDERS_UNTIL = defineString('FONDATORI_FINO_AL', { default: '' });

const prices = (): PriceIds => ({
  famigliaMese: PRICE.famigliaMese.value(),
  famigliaAnno: PRICE.famigliaAnno.value(),
  lavoroMese: PRICE.lavoroMese.value(),
  lavoroAnno: PRICE.lavoroAnno.value(),
  postoMese: PRICE.postoMese.value(),
  postoAnno: PRICE.postoAnno.value(),
});

let stripeClient: Stripe | null = null;
const stripe = () => (stripeClient ??= new Stripe(STRIPE_SECRET_KEY.value()));

const entRef = (db: Firestore, uid: string) => db.collection('entitlements').doc(uid);

async function billingEnforced(db: Firestore): Promise<boolean> {
  const snap = await db.doc('config/billing').get();
  return snap.get('enforce') === true;
}

/** Cliente Stripe dell'utente: creato al primo acquisto e salvato in entitlements/{uid}. */
async function customerFor(db: Firestore, uid: string, email: string | undefined, name: string | undefined): Promise<string> {
  const snap = await entRef(db, uid).get();
  const existing = snap.get('stripeCustomerId') as string | undefined;
  if (existing) return existing;
  const customer = await stripe().customers.create({ email, name, metadata: { uid }, preferred_locales: ['it'] });
  await entRef(db, uid).set({ stripeCustomerId: customer.id, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  return customer.id;
}

function toDoc(e: Entitlements) {
  return {
    plan: e.plan,
    status: e.status,
    interval: e.interval,
    currentPeriodEnd: e.currentPeriodEnd ? Timestamp.fromMillis(e.currentPeriodEnd) : null,
    cancelAtPeriodEnd: e.cancelAtPeriodEnd,
    trialEnd: e.trialEnd ? Timestamp.fromMillis(e.trialEnd) : null,
    subscriptionId: e.subscriptionId,
    extraSeats: e.extraSeats,
    updatedAt: FieldValue.serverTimestamp(),
  };
}

/** Ricalcola i diritti dell'utente dagli abbonamenti Stripe del cliente. */
async function refreshEntitlements(db: Firestore, customerId: string): Promise<{ uid: string; ent: Entitlements } | null> {
  const customer = await stripe().customers.retrieve(customerId);
  if (customer.deleted) return null;
  const uid = customer.metadata?.uid;
  if (!uid) {
    logger.warn('Cliente Stripe senza uid', { customerId });
    return null;
  }
  const subs = await stripe().subscriptions.list({ customer: customerId, status: 'all', limit: 20 });
  const ent = entitlementsFrom(prices(), subs.data);
  const hadTrial = subs.data.some((s) => s.trial_end !== null);
  await entRef(db, uid).set({ ...toDoc(ent), stripeCustomerId: customerId, ...(hadTrial ? { trialUsed: true } : {}) }, { merge: true });
  return { uid, ent };
}

export const createCheckoutSession = onCall({ region: REGION, secrets: [STRIPE_SECRET_KEY] }, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'Accedi per attivare un piano.');
  const plan = request.data?.plan as Exclude<Plan, 'gratis'>;
  const interval = request.data?.interval as Interval;
  if (!['famiglia', 'lavoro'].includes(plan) || !['mese', 'anno'].includes(interval)) {
    throw new HttpsError('invalid-argument', 'Piano non valido.');
  }
  const db = getFirestore();
  const ent = (await entRef(db, uid).get()).data() ?? {};
  if (ent.subscriptionId && ['active', 'trialing', 'past_due'].includes(ent.status)) {
    throw new HttpsError('already-exists', 'Hai già un abbonamento attivo: cambialo da “Gestisci abbonamento”.');
  }
  const token = request.auth!.token;
  const customer = await customerFor(db, uid, token.email, token.name);
  const founders = FOUNDERS_COUPON.value() && foundersOfferActive(FOUNDERS_UNTIL.value());
  const base = APP_URL.value();

  const session = await stripe().checkout.sessions.create({
    mode: 'subscription',
    customer,
    client_reference_id: uid,
    line_items: [{ price: priceFor(prices(), plan, interval), quantity: 1 }],
    subscription_data: {
      metadata: { uid, plan },
      ...(ent.trialUsed ? {} : { trial_period_days: TRIAL_DAYS }),
    },
    ...(founders ? { discounts: [{ coupon: FOUNDERS_COUPON.value() }] } : { allow_promotion_codes: true }),
    automatic_tax: { enabled: true },
    tax_id_collection: { enabled: true },
    billing_address_collection: 'required',
    customer_update: { address: 'auto', name: 'auto' },
    payment_method_collection: 'always',
    locale: 'it',
    success_url: `${base}/piano?esito=ok`,
    cancel_url: `${base}/piano?esito=annullato`,
  });
  return { url: session.url };
});

export const createPortalSession = onCall({ region: REGION, secrets: [STRIPE_SECRET_KEY] }, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'Accedi per gestire l’abbonamento.');
  const customer = (await entRef(getFirestore(), uid).get()).get('stripeCustomerId') as string | undefined;
  if (!customer) throw new HttpsError('failed-precondition', 'Non hai ancora un abbonamento.');
  const session = await stripe().billingPortal.sessions.create({ customer, locale: 'it', return_url: `${APP_URL.value()}/piano` });
  return { url: session.url };
});

const HANDLED = new Set([
  'checkout.session.completed',
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'customer.subscription.trial_will_end',
  'invoice.payment_failed',
  'invoice.paid',
]);

export const stripeWebhook = onRequest({ region: REGION, secrets: [STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET] }, async (req, res) => {
  let event: Stripe.Event;
  try {
    event = stripe().webhooks.constructEvent(req.rawBody, req.headers['stripe-signature'] as string, STRIPE_WEBHOOK_SECRET.value());
  } catch (e) {
    logger.warn('Firma webhook non valida', { error: String(e) });
    res.status(400).send('Firma non valida');
    return;
  }
  if (!HANDLED.has(event.type)) {
    res.json({ ignored: event.type });
    return;
  }
  const obj = event.data.object as { customer?: string | { id: string } | null };
  const customerId = typeof obj.customer === 'string' ? obj.customer : obj.customer?.id;
  if (!customerId) {
    res.json({ ok: true });
    return;
  }
  const db = getFirestore();
  const result = await refreshEntitlements(db, customerId);
  if (result) {
    logger.info('Piano aggiornato', { event: event.type, uid: result.uid, plan: result.ent.plan, status: result.ent.status });
    if (result.ent.plan === 'lavoro') await syncSeatsFor(db, result.uid).catch((e) => logger.error('Posti extra', e));
  }
  res.json({ ok: true });
});

/** Adegua la quantità di "posti extra" dell'abbonamento Lavoro alle persone negli spazi del titolare. */
async function syncSeatsFor(db: Firestore, ownerUid: string): Promise<void> {
  const ent = (await entRef(db, ownerUid).get()).data();
  if (!ent || ent.plan !== 'lavoro' || !ent.subscriptionId || !['active', 'trialing', 'past_due'].includes(ent.status)) return;
  const spaces = await db.collection('agendas').where('ownerId', '==', ownerUid).where('kind', '==', 'lavoro').get();
  const needed = extraSeatsNeeded(spaces.docs.map((d) => (d.get('members') as string[] | undefined) ?? []));
  const sub = await stripe().subscriptions.retrieve(ent.subscriptionId);
  const seatPrice = seatPriceFor(prices(), ent.interval === 'anno' ? 'anno' : 'mese');
  const seatItem = sub.items.data.find((i) => i.price.id === seatPrice);
  const current = seatItem?.quantity ?? 0;
  if (current === needed) return;
  if (!seatItem) await stripe().subscriptionItems.create({ subscription: sub.id, price: seatPrice, quantity: needed, proration_behavior: 'create_prorations' });
  else if (needed === 0) await stripe().subscriptionItems.del(seatItem.id, { proration_behavior: 'create_prorations' });
  else await stripe().subscriptionItems.update(seatItem.id, { quantity: needed, proration_behavior: 'create_prorations' });
  logger.info('Posti extra aggiornati', { ownerUid, da: current, a: needed });
}

export const syncLavoroSeats = onDocumentWritten({ document: 'agendas/{agendaId}', region: REGION, secrets: [STRIPE_SECRET_KEY] }, async (event) => {
  const before = event.data?.before.data();
  const after = event.data?.after.data();
  const doc = after ?? before;
  if (!doc || doc.kind !== 'lavoro') return;
  const sameMembers = JSON.stringify(before?.members ?? []) === JSON.stringify(after?.members ?? []);
  if (sameMembers && before?.ownerId === after?.ownerId) return;
  const owners = new Set([before?.ownerId, after?.ownerId].filter(Boolean) as string[]);
  for (const owner of owners) await syncSeatsFor(getFirestore(), owner);
});

export const enforceSpaceLimits = onDocumentCreated({ document: 'agendas/{agendaId}', region: REGION }, async (event) => {
  const data = event.data?.data();
  if (!data) return;
  const db = getFirestore();
  if (!(await billingEnforced(db))) return;
  const kind = data.kind === 'lavoro' ? 'lavoro' : 'casa';
  const plan = ((await entRef(db, data.ownerId).get()).get('plan') as Plan | undefined) ?? 'gratis';
  const owned = await db.collection('agendas').where('ownerId', '==', data.ownerId).get();
  const sameKind = owned.docs.filter((d) => (d.get('kind') === 'lavoro' ? 'lavoro' : 'casa') === kind);
  if (sameKind.length <= spaceLimit(plan, kind)) return;
  // Oltre il limite: lo spazio appena creato viene rimosso (l'app mostra prima l'invito a cambiare piano).
  if (data.inviteCode) await db.collection('agendaInvites').doc(data.inviteCode).delete().catch(() => undefined);
  await db.recursiveDelete(event.data!.ref);
  logger.info('Spazio oltre il limite del piano rimosso', { ownerId: data.ownerId, kind, plan });
});
