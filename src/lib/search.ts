import { CATEGORY_LABELS } from './labels';
import type { Item } from './types';

/** Minuscolo e senza accenti: "perché" trova "perche", "Città" trova "citta". */
export function normalize(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
}

export interface SearchHit {
  item: Item;
  score: number;
}

/**
 * Cerca negli impegni caricati (titolo, descrizione, categoria, spazio, autore).
 * Tutte le parole devono comparire; il titolo pesa di più. Risultati dal più rilevante,
 * a parità di punteggio i prossimi prima dei passati.
 */
export function searchItems(items: Item[], q: string, agendaName: (id: string | null) => string | null, today: string): SearchHit[] {
  const words = normalize(q).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const hits: SearchHit[] = [];
  for (const item of items) {
    const title = normalize(item.title);
    const rest = normalize([item.description ?? '', CATEGORY_LABELS[item.category] ?? '', agendaName(item.agendaId) ?? '', item.createdByName ?? ''].join(' '));
    let score = 0;
    let all = true;
    for (const w of words) {
      if (title.startsWith(w)) score += 4;
      else if (title.includes(w)) score += 3;
      else if (rest.includes(w)) score += 1;
      else {
        all = false;
        break;
      }
    }
    if (all) hits.push({ item, score });
  }
  const upcoming = (i: Item) => i.recurrence !== 'none' || i.date >= today;
  return hits.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const ua = upcoming(a.item);
    const ub = upcoming(b.item);
    if (ua !== ub) return ua ? -1 : 1;
    return ua ? a.item.date.localeCompare(b.item.date) : b.item.date.localeCompare(a.item.date);
  });
}
