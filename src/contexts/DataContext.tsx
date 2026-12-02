import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useAuth } from './AuthContext';
import { subscribeAgendaItems, subscribeItems, subscribeWorkItemsForMember } from '../lib/items';
import { concernsMe, filterByScope, isTitolare, isWorkSpace, itemScope } from '../lib/spaces';
import { subscribeAgendas } from '../lib/agendas';
import { subscribeProfile } from '../lib/profile';
import { DEFAULT_TIMEZONE, todayKey } from '../lib/time';
import { desiredMirrors, familyWorkItem, subscribeFamilyWork, syncFamilyWork, type FamilyWorkEntry } from '../lib/familyWork';
import { errorMessage } from '../lib/errors';
import type { Agenda, Item, Scope, UserProfile } from '../lib/types';

const SCOPE_KEY = 'agendly-scope';

function readScope(): Scope {
  try {
    const v = localStorage.getItem(SCOPE_KEY);
    return v === 'casa' || v === 'lavoro' ? v : 'tutto';
  } catch {
    return 'tutto';
  }
}

interface DataApi {
  /**
   * Agenda unificata dell'utente: voci personali, delle agende di Casa e, negli spazi
   * Lavoro, solo quelle assegnate a lui o per tutto il team.
   */
  items: Item[];
  /** `items` filtrate per contesto (Tutto / Casa / Lavoro) */
  scopedItems: Item[];
  scope: Scope;
  setScope: (s: Scope) => void;
  /** Spazi Lavoro in cui l'utente è titolare, con tutti gli impegni dei dipendenti */
  teamItems: Record<string, Item[]>;
  getAgenda: (id: string | null) => Agenda | undefined;
  scopeOf: (item: Item) => Exclude<Scope, 'tutto'>;
  /** L'utente fa parte di almeno uno spazio Lavoro */
  hasWork: boolean;
  /** Spazi Lavoro in cui l'utente è titolare */
  managedWork: Agenda[];
  itemsLoading: boolean;
  profile: UserProfile | null;
  agendas: Agenda[];
  /** Agenda predefinita per i nuovi impegni, null = personale */
  defaultAgendaId: string | null;
  agendaName: (id: string | null) => string | null;
  timezone: string;
  error: string | null;
  getItem: (id: string) => Item | undefined;
}

const Ctx = createContext<DataApi | null>(null);

export function DataProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [personal, setPersonal] = useState<Item[]>([]);
  const [shared, setShared] = useState<Record<string, Item[]>>({});
  /** Lavoro condiviso dai familiari, per agenda di Casa (comprese le copie dell'utente stesso) */
  const [familyWork, setFamilyWork] = useState<Record<string, FamilyWorkEntry[]>>({});
  const [agendas, setAgendas] = useState<Agenda[]>([]);
  const [itemsLoading, setItemsLoading] = useState(true);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [scope, setScopeState] = useState<Scope>(readScope);
  const setScope = useCallback((s: Scope) => {
    setScopeState(s);
    try {
      localStorage.setItem(SCOPE_KEY, s);
    } catch {
      /* archiviazione non disponibile */
    }
  }, []);

  useEffect(() => {
    if (!user) {
      setPersonal([]);
      setShared({});
      setFamilyWork({});
      setAgendas([]);
      setProfile(null);
      setItemsLoading(true);
      return;
    }
    const onErr = (e: Error) => setError(errorMessage(e, 'Impossibile caricare i dati. Riprova più tardi.'));
    const unsubItems = subscribeItems(
      user.uid,
      (list) => {
        setPersonal(list);
        setItemsLoading(false);
        setError(null);
      },
      (e) => {
        setItemsLoading(false);
        onErr(e);
      },
    );
    const unsubProfile = subscribeProfile(user.uid, setProfile, onErr);
    const unsubAgendas = subscribeAgendas(user.uid, setAgendas, onErr);
    return () => {
      unsubItems();
      unsubProfile();
      unsubAgendas();
    };
  }, [user]);

  // Le voci di un'agenda appena creata sono leggibili solo dopo la conferma del server.
  // Ogni chiave contiene anche il ruolo: se un dipendente diventa titolare la sottoscrizione cambia.
  const uid = user?.uid;
  const agendaIds = agendas
    .filter((a) => !a.pending)
    .map((a) => `${a.id}:${!isWorkSpace(a) ? 'casa' : isTitolare(a, uid) ? 'titolare' : 'dipendente'}`)
    .join(',');
  const [retryTick, setRetryTick] = useState(0);
  const retries = useRef(0);
  useEffect(() => {
    if (!agendaIds || !uid) {
      setShared({});
      return;
    }
    const entries = agendaIds.split(',').map((k) => k.split(':') as [string, string]);
    const ids = entries.map(([id]) => id);
    setShared((prev) => Object.fromEntries(Object.entries(prev).filter(([id]) => ids.includes(id))));
    const timers: ReturnType<typeof setTimeout>[] = [];
    const unsubs = entries.map(([id, mode]) => {
      const onData = (list: Item[]) => {
        retries.current = 0;
        setShared((prev) => ({ ...prev, [id]: list }));
      };
      const onError = (e: Error) => {
        console.error('Agenda condivisa non disponibile', id, e);
        if (retries.current++ < 5) timers.push(setTimeout(() => setRetryTick((t) => t + 1), 2000 * retries.current));
      };
      return mode === 'dipendente' ? subscribeWorkItemsForMember(id, uid, onData, onError) : subscribeAgendaItems(id, onData, onError);
    });
    return () => {
      unsubs.forEach((u) => u());
      timers.forEach(clearTimeout);
    };
  }, [agendaIds, retryTick, uid]);

  const casaIds = agendas
    .filter((a) => !a.pending && !isWorkSpace(a))
    .map((a) => a.id)
    .join(',');
  useEffect(() => {
    if (!casaIds || !uid) {
      setFamilyWork({});
      return;
    }
    const ids = casaIds.split(',');
    setFamilyWork((prev) => Object.fromEntries(Object.entries(prev).filter(([id]) => ids.includes(id))));
    const unsubs = ids.map((id) =>
      subscribeFamilyWork(
        id,
        (list) => setFamilyWork((prev) => ({ ...prev, [id]: list })),
        (e) => console.error('Lavoro condiviso non disponibile', id, e),
      ),
    );
    return () => unsubs.forEach((u) => u());
  }, [casaIds, uid]);

  const value = useMemo<DataApi>(() => {
    const byAgenda = new Map(agendas.map((a) => [a.id, a]));
    const getAgenda = (id: string | null) => (id ? byAgenda.get(id) : undefined);
    const teamItems: Record<string, Item[]> = {};
    const sharedMine: Item[] = [];
    for (const [id, list] of Object.entries(shared)) {
      const agenda = byAgenda.get(id);
      if (!agenda) continue;
      if (!isWorkSpace(agenda)) {
        sharedMine.push(...list);
        continue;
      }
      if (isTitolare(agenda, uid)) teamItems[id] = list;
      sharedMine.push(...(uid ? list.filter((i) => concernsMe(i, uid)) : []));
    }
    // Lavoro dei familiari: solo di chi è ancora membro, mai le proprie copie (l'originale c'è già).
    const familyMine = new Map<string, Item>();
    for (const [id, list] of Object.entries(familyWork)) {
      const casa = byAgenda.get(id);
      if (!casa) continue;
      for (const e of list) {
        if (e.data.ownerUid === uid || !casa.members.includes(e.data.ownerUid) || familyMine.has(e.id)) continue;
        familyMine.set(e.id, familyWorkItem(e, casa));
      }
    }
    const items = [...personal, ...sharedMine, ...familyMine.values()].sort((a, b) => a.startAt.getTime() - b.startAt.getTime());
    // getItem trova anche gli impegni dei dipendenti, così il titolare ne apre il dettaglio dalla pagina Team.
    const byId = new Map([...Object.values(teamItems).flat(), ...items].map((i) => [i.id, i]));
    const names = new Map(agendas.map((a) => [a.id, a.name]));
    const preferred = profile?.defaultAgendaId ?? null;
    const scopeOf = (item: Item) => itemScope(item, getAgenda(item.agendaId));
    const workSpaces = agendas.filter(isWorkSpace);
    return {
      items,
      scopedItems: filterByScope(items, scope, getAgenda),
      scope,
      setScope,
      teamItems,
      getAgenda,
      scopeOf,
      hasWork: workSpaces.length > 0,
      managedWork: workSpaces.filter((a) => isTitolare(a, uid)),
      itemsLoading,
      profile,
      agendas,
      defaultAgendaId: preferred && names.has(preferred) ? preferred : null,
      agendaName: (id) => (id ? (names.get(id) ?? 'Agenda condivisa') : null),
      timezone: profile?.timezone || DEFAULT_TIMEZONE,
      error,
      getItem: (id) => byId.get(id),
    };
  }, [personal, shared, familyWork, agendas, itemsLoading, profile, error, scope, setScope, uid]);

  // Sincronizza le copie del proprio lavoro nelle agende di Casa (o le rimuove se l'opzione è spenta).
  // Parte solo quando tutto è caricato, altrimenti cancellerebbe copie di impegni non ancora arrivati.
  const shareWork = !!profile?.shareWorkWithFamily;
  const ownerName = profile?.displayName || user?.displayName || user?.email?.split('@')[0] || 'Familiare';
  const ready =
    !!uid &&
    !!profile &&
    !itemsLoading &&
    agendas.filter((a) => !a.pending).every((a) => a.id in shared) &&
    (casaIds ? casaIds.split(',').every((id) => id in familyWork) : false);
  const lastFailure = useRef(0);
  useEffect(() => {
    if (!ready || !uid || !casaIds || !navigator.onLine) return;
    if (Date.now() - lastFailure.current < 60_000) return;
    const timer = setTimeout(() => {
      const work = value.items.filter((i) => !i.sharedWork && value.scopeOf(i) === 'lavoro');
      const desired = shareWork
        ? desiredMirrors(work, uid, ownerName, (i) => (i.agendaId ? (value.getAgenda(i.agendaId)?.name ?? null) : null), todayKey(value.timezone))
        : new Map();
      syncFamilyWork(casaIds.split(','), desired, familyWork, uid).catch((e) => {
        lastFailure.current = Date.now();
        console.error('Sincronizzazione lavoro condiviso non riuscita', e);
      });
    }, 1500);
    return () => clearTimeout(timer);
  }, [ready, uid, casaIds, shareWork, ownerName, value, familyWork]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useData(): DataApi {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useData fuori da DataProvider');
  return ctx;
}
