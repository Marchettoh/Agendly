import { initializeApp, type FirebaseApp } from 'firebase/app';
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from 'firebase/app-check';
import { connectAuthEmulator, getAuth, GoogleAuthProvider, type Auth } from 'firebase/auth';
import {
  connectFirestoreEmulator,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  type Firestore,
} from 'firebase/firestore';

const config = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};

export const useEmulators = import.meta.env.VITE_USE_EMULATORS === 'true';
export const isFirebaseConfigured = Boolean(config.apiKey && config.projectId && config.appId);
export const vapidKey = import.meta.env.VITE_FIREBASE_VAPID_KEY ?? '';
/** Chiave del sito reCAPTCHA Enterprise per App Check: se assente, App Check resta spento. */
const appCheckSiteKey = import.meta.env.VITE_APPCHECK_SITE_KEY ?? '';
export const firebaseConfig = config;

let app: FirebaseApp | null = null;
let auth: Auth | null = null;
let db: Firestore | null = null;

if (isFirebaseConfigured) {
  app = initializeApp(config);
  // App Check: solo l'app vera (non script o bot) può usare database, login e funzioni.
  if (appCheckSiteKey) {
    if (import.meta.env.DEV || useEmulators) {
      (self as unknown as { FIREBASE_APPCHECK_DEBUG_TOKEN?: boolean | string }).FIREBASE_APPCHECK_DEBUG_TOKEN = import.meta.env.VITE_APPCHECK_DEBUG_TOKEN || true;
    }
    initializeAppCheck(app, { provider: new ReCaptchaEnterpriseProvider(appCheckSiteKey), isTokenAutoRefreshEnabled: true });
  }
  auth = getAuth(app);
  auth.languageCode = 'it';
  db = initializeFirestore(app, {
    localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
  });
  if (useEmulators) {
    connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
    connectFirestoreEmulator(db, '127.0.0.1', 8080);
  }
}

export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

/** Regione delle Cloud Functions richiamabili dall'app (la stessa del database). */
export const FUNCTIONS_REGION = 'europe-west8';

/** Cloud Functions caricate solo quando servono, per non appesantire l'avvio. */
export async function getCallable<I = unknown, O = unknown>(name: string) {
  const { getFunctions, httpsCallable, connectFunctionsEmulator } = await import('firebase/functions');
  const functions = getFunctions(getFirebase().app, FUNCTIONS_REGION);
  if (useEmulators && !(functions as unknown as { emulatorOrigin?: string }).emulatorOrigin) {
    connectFunctionsEmulator(functions, '127.0.0.1', 5001);
  }
  return httpsCallable<I, O>(functions, name);
}

export function getFirebase() {
  if (!app || !auth || !db) throw new Error('Firebase non configurato');
  return { app, auth, db };
}
