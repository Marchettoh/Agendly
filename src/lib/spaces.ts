/**
 * Spazi Casa e Lavoro: ruoli e visibilità degli impegni lato client.
 *
 * Queste funzioni rispecchiano firestore.rules, che restano l'unica vera garanzia:
 * qui servono solo a mostrare o nascondere i comandi giusti. Nessun dato che
 * l'utente non può leggere arriva mai al client, perché le regole lo impediscono.
 */
import type { Agenda, Item, MemberRole, Scope, SpaceKind } from './types';

/** Le agende create prima degli spazi Lavoro sono agende di Casa. */
export const spaceKind = (agenda: Pick<Agenda, 'kind'> | undefined | null): SpaceKind => (agenda?.kind === 'lavoro' ? 'lavoro' : 'casa');

export const isWorkSpace = (agenda: Pick<Agenda, 'kind'> | undefined | null) => spaceKind(agenda) === 'lavoro';

/** Titolare di uno spazio Lavoro (il fondatore lo è sempre). */
export function isTitolare(agenda: Pick<Agenda, 'kind' | 'admins' | 'ownerId'> | undefined | null, uid: string | undefined): boolean {
  if (!agenda || !uid || !isWorkSpace(agenda)) return false;
  return agenda.ownerId === uid || (agenda.admins ?? []).includes(uid);
}

/** Può gestire membri, nome e link di invito. */
export function canManage(agenda: Agenda, uid: string | undefined): boolean {
  if (!uid) return false;
  return agenda.ownerId === uid || isTitolare(agenda, uid);
}

export function roleOf(agenda: Agenda, uid: string): MemberRole {
  if (!isWorkSpace(agenda)) return 'familiare';
  return isTitolare(agenda, uid) ? 'titolare' : 'dipendente';
}

/**
 * Contesto di un impegno: gli impegni degli spazi Lavoro sono "lavoro", quelli
 * delle agende di Casa sono "casa". Gli impegni personali (privati) seguono la
 * categoria: un impegno personale di categoria Lavoro appare nel filtro Lavoro
 * dell'utente ma resta comunque invisibile al titolare.
 */
export function itemScope(item: Pick<Item, 'agendaId' | 'category' | 'familyShare'>, agenda: Agenda | undefined): Exclude<Scope, 'tutto'> {
  // Il lavoro condiviso da un familiare fa parte della vita di casa di chi lo guarda.
  if (item.familyShare) return 'casa';
  if (item.agendaId) return isWorkSpace(agenda) ? 'lavoro' : 'casa';
  return item.category === 'lavoro' ? 'lavoro' : 'casa';
}

export function filterByScope(items: Item[], scope: Scope, agendaOf: (id: string | null) => Agenda | undefined): Item[] {
  if (scope === 'tutto') return items;
  return items.filter((i) => itemScope(i, agendaOf(i.agendaId)) === scope);
}

/**
 * Impegni di lavoro che riguardano direttamente l'utente: assegnati a lui o
 * pubblicati per tutto il team. Il titolare legge anche quelli dei dipendenti,
 * ma nella sua agenda unificata vede solo i propri (gli altri sono nella pagina Team).
 */
export function concernsMe(item: Item, uid: string): boolean {
  if (item.visibility === 'team') return true;
  if ((item.assignees ?? []).includes(uid)) return true;
  return !item.assignees?.length && item.createdBy === uid;
}

/** Stessa logica delle regole Firestore per la modifica. */
export function canEditItem(item: Item, agenda: Agenda | undefined, uid: string | undefined): boolean {
  if (!uid || item.familyShare) return false;
  if (!item.agendaId) return true;
  if (!agenda || !agenda.members.includes(uid)) return false;
  if (!isWorkSpace(agenda)) return true;
  if (isTitolare(agenda, uid)) return true;
  return item.visibility !== 'team' && (item.assignees ?? []).includes(uid);
}

/** Stessa logica delle regole Firestore per l'eliminazione. */
export function canDeleteItem(item: Item, agenda: Agenda | undefined, uid: string | undefined): boolean {
  if (!uid || item.familyShare) return false;
  if (!item.agendaId) return true;
  if (!agenda || !agenda.members.includes(uid)) return false;
  if (!isWorkSpace(agenda) || isTitolare(agenda, uid)) return true;
  const a = item.assignees ?? [];
  return item.createdBy === uid && a.length === 1 && a[0] === uid;
}

export const ROLE_LABELS: Record<MemberRole, string> = {
  titolare: 'Titolare',
  dipendente: 'Dipendente',
  familiare: 'Familiare',
};

export const SPACE_LABELS: Record<SpaceKind, string> = {
  casa: 'Casa',
  lavoro: 'Lavoro',
};

export const SCOPE_LABELS: Record<Scope, string> = {
  tutto: 'Tutto',
  casa: 'Casa',
  lavoro: 'Lavoro',
};

/** Può segnare un impegno di lavoro come riservato (mai alla famiglia): titolare o chi l'ha creato. */
export function canSetRiservato(item: Pick<Item, 'createdBy'> | undefined, agenda: Agenda | undefined, uid: string | undefined): boolean {
  if (!uid || !isWorkSpace(agenda)) return false;
  return isTitolare(agenda, uid) || !item || item.createdBy === uid;
}

/** Nomi leggibili degli assegnatari ("Mario, Giulia"). */
export function assigneeNames(item: Item, agenda: Agenda | undefined, uid?: string): string[] {
  return (item.assignees ?? []).map((a) => (a === uid ? 'Tu' : (agenda?.memberNames[a] ?? 'Ex membro')));
}

/** Colori dei badge: verde per Casa, indaco per Lavoro. */
export const SPACE_STYLES: Record<SpaceKind, string> = {
  casa: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300',
  lavoro: 'bg-indigo-50 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300',
};
