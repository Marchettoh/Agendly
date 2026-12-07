import { doc, getDoc, onSnapshot, serverTimestamp, setDoc } from 'firebase/firestore';
import type { User } from 'firebase/auth';
import { getFirebase } from './firebase';
import { detectTimezone } from './time';
import type { UserProfile } from './types';

/** Chi spunta i Termini (o sceglie Google) prima di creare l'account: il profilo nasce con l'accettazione. */
export const TERMS_PENDING_KEY = 'agendly-terms-pending';

export function markTermsAccepted(version: string) {
  try {
    sessionStorage.setItem(TERMS_PENDING_KEY, version);
  } catch {
    /* archiviazione non disponibile */
  }
}

function takePendingTerms(): string | null {
  try {
    const v = sessionStorage.getItem(TERMS_PENDING_KEY);
    sessionStorage.removeItem(TERMS_PENDING_KEY);
    return v;
  } catch {
    return null;
  }
}

export async function acceptTerms(uid: string, version: string): Promise<void> {
  await setDoc(profileRef(uid), { termsVersion: version, termsAcceptedAt: serverTimestamp(), updatedAt: serverTimestamp() }, { merge: true });
}

const profileRef = (uid: string) => doc(getFirebase().db, 'users', uid);

export async function ensureProfile(user: User, displayName?: string): Promise<void> {
  const ref = profileRef(user.uid);
  const snap = await getDoc(ref).catch(() => null);
  if (snap?.exists()) return;
  const profile: UserProfile = {
    displayName: displayName ?? user.displayName ?? user.email?.split('@')[0] ?? '',
    email: user.email ?? '',
    timezone: detectTimezone(),
    notificationsEnabled: false,
    theme: 'system',
  };
  const terms = takePendingTerms();
  await setDoc(
    ref,
    { ...profile, ...(terms ? { termsVersion: terms, termsAcceptedAt: serverTimestamp() } : {}), createdAt: serverTimestamp(), updatedAt: serverTimestamp() },
    { merge: true },
  );
}

export function subscribeProfile(uid: string, cb: (p: UserProfile | null) => void, onError: (e: Error) => void) {
  return onSnapshot(profileRef(uid), (s) => cb(s.exists() ? (s.data() as UserProfile) : null), onError);
}

export async function updateProfile(uid: string, patch: Partial<UserProfile>): Promise<void> {
  const write = setDoc(profileRef(uid), { ...patch, updatedAt: serverTimestamp() }, { merge: true });
  if (!navigator.onLine) {
    write.catch(console.error);
    return;
  }
  await write;
}
