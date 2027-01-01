import {
  EmailAuthProvider,
  reauthenticateWithCredential,
  reauthenticateWithPopup,
  sendEmailVerification,
  type User,
} from 'firebase/auth';
import { collection, getDocs } from 'firebase/firestore';
import { getCallable, getFirebase, googleProvider } from './firebase';
import { buildCalendar } from './ics';
import type { Agenda, Item, UserProfile } from './types';

/** Versione dei Termini di servizio e della privacy che l'utente ha accettato. */
export const TERMS_VERSION = '2026-12-07';

/** Lunghezza minima della password (va impostata uguale nella password policy di Firebase Auth). */
export const PASSWORD_MIN = 8;

export const usesPassword = (user: User) => user.providerData.some((p) => p.providerId === 'password');

export async function sendVerification(user: User): Promise<void> {
  try {
    await sendEmailVerification(user, { url: `${window.location.origin}/oggi` });
  } catch (e) {
    // Dominio non tra quelli autorizzati in Firebase Auth: invio senza link di ritorno all'app.
    const code = (e as { code?: string }).code;
    if (code !== 'auth/unauthorized-continue-uri' && code !== 'auth/invalid-continue-uri') throw e;
    await sendEmailVerification(user);
  }
}

const RESEND_KEY = 'agendly:verifica-inviata';
/** Firebase rifiuta gli invii ravvicinati allo stesso indirizzo (auth/too-many-requests). */
const RESEND_GAP_S = 120;

export function markVerificationSent(): void {
  try {
    localStorage.setItem(RESEND_KEY, String(Date.now()));
  } catch {
    /* storage non disponibile */
  }
}

/** Secondi da attendere prima di poter chiedere un'altra email di conferma. */
export function secondsUntilResend(): number {
  try {
    const last = Number(localStorage.getItem(RESEND_KEY) || 0);
    return Math.max(0, Math.ceil((last + RESEND_GAP_S * 1000 - Date.now()) / 1000));
  } catch {
    return 0;
  }
}

/** Conferma l'identità prima delle operazioni delicate (eliminazione account). */
export async function reauthenticate(user: User, password?: string): Promise<void> {
  if (usesPassword(user)) {
    if (!password) throw Object.assign(new Error('Inserisci la password per confermare.'), { code: 'auth/missing-password' });
    await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email ?? '', password));
  } else {
    await reauthenticateWithPopup(user, googleProvider);
  }
}

/** Elimina account e dati sul server (Cloud Function deleteAccount), poi pulisce questo dispositivo. */
export async function deleteMyAccount(user: User, password?: string): Promise<void> {
  await reauthenticate(user, password);
  const call = await getCallable<void, { ok: boolean }>('deleteAccount');
  await call();
  try {
    localStorage.clear();
  } catch {
    /* archiviazione non disponibile */
  }
  await getFirebase().auth.signOut().catch(() => undefined);
}

function download(filename: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const serialize = (v: unknown): unknown =>
  v && typeof v === 'object' && 'toDate' in v && typeof (v as { toDate: unknown }).toDate === 'function'
    ? (v as { toDate(): Date }).toDate().toISOString()
    : v instanceof Date
      ? v.toISOString()
      : Array.isArray(v)
        ? v.map(serialize)
        : v && typeof v === 'object'
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, serialize(x)]))
          : v;

/**
 * Portabilità dei dati (art. 20 GDPR): scarica un file JSON con profilo, impegni visibili,
 * lista e spazi, più un file .ics importabile in qualsiasi calendario.
 */
export async function exportMyData(user: User, profile: UserProfile | null, items: Item[], agendas: Agenda[]): Promise<void> {
  const lista = await getDocs(collection(getFirebase().db, 'users', user.uid, 'lista')).catch(() => null);
  const timbrature = await getDocs(collection(getFirebase().db, 'users', user.uid, 'timbrature')).catch(() => null);
  const data = {
    esportatoIl: new Date().toISOString(),
    account: { uid: user.uid, email: user.email, emailVerificata: user.emailVerified, creato: user.metadata.creationTime },
    profilo: profile,
    impegni: items,
    lista: lista?.docs.map((d) => ({ id: d.id, ...d.data() })) ?? [],
    presenze: timbrature?.docs.map((d) => ({ id: d.id, ...d.data() })) ?? [],
    spazi: agendas.map((a) => ({ id: a.id, nome: a.name, tipo: a.kind ?? 'casa', fondatore: a.ownerId === user.uid, membri: Object.values(a.memberNames ?? {}) })),
  };
  const day = new Date().toISOString().slice(0, 10);
  download(`agendly-dati-${day}.json`, JSON.stringify(serialize(data), null, 2), 'application/json');
  download(`agendly-${day}.ics`, buildCalendar(items, 'Agendly'), 'text/calendar');
}
