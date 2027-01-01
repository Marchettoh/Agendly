/**
 * Segnalazione degli errori dell'app: niente servizi esterni, gli errori arrivano a una Cloud Function
 * (/api/errori) che li scrive nei log di Google Cloud, dove Error Reporting li raggruppa e avvisa.
 * Non si inviano dati personali: solo messaggio, stack, pagina (senza query) e browser.
 */

const MAX_PER_SESSION = 10;
const ENDPOINT = '/api/errori';
let sent = 0;
const seen = new Set<string>();

export interface ClientErrorReport {
  message: string;
  stack?: string;
  page: string;
  release: string;
  ua: string;
  kind: 'error' | 'promise' | 'react';
}

/** Messaggi che non dipendono da noi (estensioni, rete, script esterni). */
export function ignorable(message: string): boolean {
  return /ResizeObserver loop|Script error\.?$|Failed to fetch dynamically imported module|Load failed|NetworkError|chrome-extension:|moz-extension:/i.test(message);
}

export function buildReport(error: unknown, kind: ClientErrorReport['kind'], location: { pathname: string } = window.location): ClientErrorReport | null {
  const e = error instanceof Error ? error : new Error(typeof error === 'string' ? error : JSON.stringify(error ?? 'Errore sconosciuto'));
  const message = `${e.name}: ${e.message}`.slice(0, 500);
  if (ignorable(message)) return null;
  return {
    message,
    stack: e.stack?.slice(0, 4000),
    // Solo il percorso: id di impegni e codici di invito nella query non servono
    page: location.pathname.replace(/\/unisciti\/[^/]+/, '/unisciti/…').slice(0, 200),
    release: import.meta.env.VITE_RELEASE || 'dev',
    ua: navigator.userAgent.slice(0, 300),
    kind,
  };
}

export function reportError(error: unknown, kind: ClientErrorReport['kind'] = 'error'): void {
  const report = buildReport(error, kind);
  if (!report) return;
  if (import.meta.env.DEV || import.meta.env.VITE_USE_EMULATORS === 'true') {
    console.warn('[monitoraggio]', report.message);
    return;
  }
  if (sent >= MAX_PER_SESSION || seen.has(report.message)) return;
  seen.add(report.message);
  sent++;
  const body = JSON.stringify(report);
  try {
    if (!navigator.sendBeacon?.(ENDPOINT, new Blob([body], { type: 'application/json' }))) {
      void fetch(ENDPOINT, { method: 'POST', body, headers: { 'content-type': 'application/json' }, keepalive: true }).catch(() => undefined);
    }
  } catch {
    /* il monitoraggio non deve mai rompere l'app */
  }
}

export function installErrorMonitoring(): void {
  window.addEventListener('error', (e) => reportError(e.error ?? e.message, 'error'));
  window.addEventListener('unhandledrejection', (e) => reportError(e.reason, 'promise'));
}
