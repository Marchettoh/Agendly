import { describe, expect, it } from 'vitest';
import { parseClientError } from '../functions/src/clientErrors';
import { buildReport, ignorable } from '../src/lib/monitoring';
import { whatsappUrl } from '../src/lib/invite';

describe('segnalazione errori', () => {
  it('il browser manda solo messaggio, stack, percorso senza codici di invito e versione', () => {
    const r = buildReport(new TypeError('x is undefined'), 'react', { pathname: '/unisciti/abcdef123' });
    expect(r).toMatchObject({ message: 'TypeError: x is undefined', page: '/unisciti/…', kind: 'react' });
    expect(r?.stack).toContain('TypeError');
    expect(buildReport('stringa', 'promise', { pathname: '/oggi' })?.message).toBe('Error: stringa');
  });

  it('ignora il rumore di estensioni e rete', () => {
    expect(ignorable('Error: ResizeObserver loop completed with undelivered notifications.')).toBe(true);
    expect(ignorable('TypeError: Failed to fetch dynamically imported module: /assets/x.js')).toBe(true);
    expect(ignorable('TypeError: item.date is undefined')).toBe(false);
    expect(buildReport(new Error('Script error.'), 'error', { pathname: '/' })).toBeNull();
  });

  it('il server accetta solo segnalazioni valide dal sito, tagliando i campi lunghi', () => {
    const ok = parseClientError({ message: 'Error: x', stack: 's'.repeat(9000), page: '/oggi', kind: 'boh' }, 'https://agendly-372bf.web.app');
    expect(ok?.stack.length).toBe(4000);
    expect(ok?.kind).toBe('error');
    expect(parseClientError(JSON.stringify({ message: 'Error: y' }), undefined)?.message).toBe('Error: y');
    expect(parseClientError({ message: 'Error: x' }, 'https://evil.example')).toBeNull();
    expect(parseClientError({ stack: 'senza messaggio' }, undefined)).toBeNull();
    expect(parseClientError('{rotto', undefined)).toBeNull();
  });
});

describe('inviti', () => {
  it('WhatsApp riceve testo e link già scritti', () => {
    const u = whatsappUrl('Unisciti a “Family” su Agendly', 'https://agendly-372bf.web.app/unisciti/abc');
    expect(u.startsWith('https://wa.me/?text=')).toBe(true);
    expect(decodeURIComponent(u.split('text=')[1])).toBe('Unisciti a “Family” su Agendly: https://agendly-372bf.web.app/unisciti/abc');
  });
});
