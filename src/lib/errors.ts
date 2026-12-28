import { FirebaseError } from 'firebase/app';
import { reportError } from './monitoring';

const MESSAGES: Record<string, string> = {
  'auth/invalid-email': 'L’indirizzo email non è valido.',
  'auth/missing-email': 'Inserisci il tuo indirizzo email.',
  'auth/missing-password': 'Inserisci la password.',
  'auth/user-disabled': 'Questo account è stato disattivato.',
  'auth/user-not-found': 'Nessun account trovato con questa email.',
  'auth/wrong-password': 'Password errata. Riprova.',
  'auth/invalid-credential': 'Email o password non corrette.',
  'auth/invalid-login-credentials': 'Email o password non corrette.',
  'auth/email-already-in-use': 'Esiste già un account con questa email.',
  'auth/weak-password': 'La password è troppo debole: usa almeno 8 caratteri con lettere e numeri.',
  'auth/too-many-requests': 'Troppi tentativi. Attendi qualche minuto e riprova.',
  'auth/network-request-failed': 'Connessione assente. Controlla la rete e riprova.',
  'auth/popup-closed-by-user': 'Accesso con Google annullato.',
  'auth/cancelled-popup-request': 'Accesso con Google annullato.',
  'auth/popup-blocked': 'Il browser ha bloccato la finestra di accesso. Consenti i popup e riprova.',
  'auth/operation-not-allowed': 'Questo metodo di accesso non è abilitato nel progetto Firebase.',
  'auth/unauthorized-domain': 'Dominio non autorizzato per l’accesso. Aggiungilo nella console Firebase.',
  'auth/requires-recent-login': 'Per sicurezza, esci e accedi di nuovo prima di ripetere l’operazione.',
  'auth/password-does-not-meet-requirements': 'La password non rispetta i requisiti: almeno 8 caratteri con lettere maiuscole, minuscole e numeri.',
  'auth/too-many-requests-verification': 'Email già inviata da poco. Riprova tra qualche minuto.',
  'functions/failed-precondition': 'Per sicurezza conferma di nuovo la tua identità e riprova.',
  'functions/unauthenticated': 'Accedi di nuovo per continuare.',
  'functions/internal': 'Il server non ha completato l’operazione. Riprova tra poco.',
  'functions/unavailable': 'Servizio non raggiungibile. Riprova tra poco.',
  'permission-denied': 'Non hai i permessi per questa operazione.',
  unavailable: 'Servizio non raggiungibile. Le modifiche verranno sincronizzate appena torni online.',
  'not-found': 'Elemento non trovato.',
  'deadline-exceeded': 'L’operazione ha impiegato troppo tempo. Riprova.',
  'messaging/permission-blocked': 'Le notifiche sono bloccate dal browser.',
  'messaging/unsupported-browser': 'Questo browser non supporta le notifiche push.',
  'messaging/token-subscribe-failed': 'Impossibile registrare il dispositivo per le notifiche. Riprova.',
};

export function errorMessage(err: unknown, fallback = 'Si è verificato un errore imprevisto. Riprova.'): string {
  if (err instanceof FirebaseError) {
    if (MESSAGES[err.code]) return MESSAGES[err.code];
    // Codice non previsto: lo segnaliamo e lo mostriamo, così si può capire cosa è successo.
    reportError(err);
    return `${fallback} (codice: ${err.code})`;
  }
  if (err && typeof err === 'object' && 'code' in err && typeof err.code === 'string' && MESSAGES[err.code]) {
    return MESSAGES[err.code];
  }
  if (err instanceof Error && err.message && /[àèéìòù]|\s(il|la|di|non)\s/i.test(err.message)) return err.message;
  reportError(err);
  if (err instanceof Error && err.message) return `${fallback} (${err.message.slice(0, 80)})`;
  return fallback;
}
