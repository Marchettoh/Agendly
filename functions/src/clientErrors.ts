/** Valida e ripulisce una segnalazione d'errore inviata dal browser (endpoint pubblico: niente di fidato). */
export interface ClientError {
  message: string;
  stack: string;
  page: string;
  release: string;
  ua: string;
  kind: string;
}

const ALLOWED_ORIGINS = /^https:\/\/(agendly-372bf\.(web\.app|firebaseapp\.com)|([a-z0-9-]+\.)?agendly\.(app|it))$/;

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');

export function parseClientError(body: unknown, origin: string | undefined): ClientError | null {
  // Le richieste da altri siti vengono ignorate (sendBeacon dallo stesso sito non è cross-origin e può non avere Origin).
  if (origin && !ALLOWED_ORIGINS.test(origin)) return null;
  let data = body;
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data);
    } catch {
      return null;
    }
  }
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  const message = str(d.message, 500);
  if (!message) return null;
  return {
    message,
    stack: str(d.stack, 4000),
    page: str(d.page, 200),
    release: str(d.release, 60),
    ua: str(d.ua, 300),
    kind: ['error', 'promise', 'react'].includes(d.kind as string) ? (d.kind as string) : 'error',
  };
}
