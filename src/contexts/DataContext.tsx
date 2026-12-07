import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useAuth } from './AuthContext';
import { setEditorName, subscribeAgendaItems, subscribeItems, subscribeWorkItemsForMember } from '../lib/items';
import { concernsMe, filterByScope, isTitolare, isWorkSpace, itemScope } from '../lib/spaces';
import { subscribeAgendas } from '../lib/agendas';
import { subscribeProfile } from '../lib/profile';
import { FREE_ENTITLEMENTS, subscribeBillingEnforced, subscribeEntitlements, type Entitlements } from '../lib/billing';
import { historyMonths, type Plan } from '../lib/plans';

/** Mesi di storico scaricati all'avvio anche con i piani a pagamento (il resto si cerca a richiesta). */
export const HISTORY_WINDOW_MONTHS = 24;
import { DEFAULT_TIMEZONE, addMonthsKey, todayKey } from '../lib/time';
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
  /** true dopo il primo elenco delle agende: prima `agendas` è vuoto anche per chi ne ha */
  agendasReady: boolean;
  /** Agenda predefinita per i nuovi impegni, null = personale */
  defaultAgendaId: string | null;
  agendaName: (id: string | null) => string | null;
  timezone: string;
  error: string | null;
  getItem: (id: string) => Item | undefined;
  /** Abbonamento dell'utente (entitlements/{uid}) */
  entitlements: Entitlements;
  /** true quando i limiti dei piani sono attivi (config/billing.enforce, dopo il lancio) */
  limitsActive: boolean;
  /** Piano su cui calcolare i limiti: durante la beta (limiti spenti) è tutto sbloccato */
  effectivePlan: Plan;
  /** Impegni singoli prima di questa data non sono caricati (vedi fetchOlderItems) */
  historyCutoff: string;
  /** Il piano consente di cercare nello storico più vecchio */
  fullHistory: boolean;
}

const Ctx = createContext<DataApi | null>(null);

export function DataProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [personal, setPersonal] = useState<Item[]>([]);
  const [shared, setShared] = useState<Record<string, Item[]>>({});
  const [agendas, setAgendas] = useState<Agenda[]>([]);
  const [agendasReady, setAgendasReady] = useState(false);
  const [itemsLoading, setItemsLoading] = useState(true);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [entitlements, setEntitlements] = useState<Entitlements>(FREE_ENTITLEMENTS);
  const [limitsActive, setLimitsActive] = useState(false);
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
      setAgendas([]);
      setAgendasReady(false);
      setProfile(null);
      setItemsLoading(true);
      return;
    }
    const onErr = (e: Error) => setError(errorMessage(e, 'Impossibile caricare i dati. Riprova più tardi.'));
    const unsubProfile = subscribeProfile(user.uid, setProfile, onErr);
    const unsubEnt = subscribeEntitlements(user.uid, setEntitlements);
    const unsubEnforced = subscribeBillingEnforced(setLimitsActive);
    const unsubAgendas = subscribeAgendas(
      user.uid,
      (list) => {
        setAgendas(list);
        setAgendasReady(true);
      },
      (e) => {
        setAgendasReady(true);
        onErr(e);
      },
    );
    return () => {
      unsubProfile();
      unsubEnt();
      unsubEnforced();
      unsubAgendas();
    };
  }, [user]);

  // Finestra dello storico: si scaricano solo gli impegni recenti (e tutte le serie ricorrenti).
  // Gratis con i limiti attivi: 12 mesi; altrimenti 24, e lo storico più vecchio si cerca a richiesta.
  const plan = limitsActive ? entitlements.plan : 'lavoro';
  const windowMonths = Math.min(historyMonths(plan), HISTORY_WINDOW_MONTHS);
  const historyCutoff = addMonthsKey(todayKey(profile?.timezone || DEFAULT_TIMEZONE), -windowMonths);
  useEffect(() => {
    if (!user) return;
    const onErr = (e: Error) => setError(errorMessage(e, 'Impossibile caricare i dati. Riprova più tardi.'));
    return subscribeItems(
      user.uid,
      historyCutoff,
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
  }, [user, historyCutoff]);

  // Il nome firmato sulle modifiche degli impegni condivisi (avvisi "Marco ha cambiato l'orario").
  useEffect(() => {
    setEditorName(profile?.displayName || user?.displayName || user?.email?.split('@')[0] || '');
  }, [profile?.displayName, user]);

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
      return mode === 'dipendente' ? subscribeWorkItemsForMember(id, uid, historyCutoff, onData, onError) : subscribeAgendaItems(id, historyCutoff, onData, onError);
    });
    return () => {
      unsubs.forEach((u) => u());
      timers.forEach(clearTimeout);
    };
  }, [agendaIds, retryTick, uid, historyCutoff]);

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
    const items = [...personal, ...sharedMine].sort((a, b) => a.startAt.getTime() - b.startAt.getTime());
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
      agendasReady,
      defaultAgendaId: preferred && names.has(preferred) ? preferred : null,
      agendaName: (id) => (id ? (names.get(id) ?? 'Agenda condivisa') : null),
      timezone: profile?.timezone || DEFAULT_TIMEZONE,
      error,
      getItem: (id) => byId.get(id),
      entitlements,
      limitsActive,
      effectivePlan: limitsActive ? entitlements.plan : 'lavoro',
      historyCutoff,
      fullHistory: historyMonths(plan) === Infinity,
    };
  }, [personal, shared, agendas, agendasReady, itemsLoading, profile, error, scope, setScope, uid, entitlements, limitsActive, historyCutoff, plan]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useData(): DataApi {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useData fuori da DataProvider');
  return ctx;
}
