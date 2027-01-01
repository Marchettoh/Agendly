import { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import { isWorkSpace } from '../lib/spaces';
import { subscribeMonth, subscribeOpen, subscribeOre, type OreSettings, type Turno } from '../lib/presenze';

export interface Presente {
  uid: string;
  name: string;
  mine: boolean;
  ore: OreSettings;
}

/** Chi ha le presenze attive e mi riguarda: io e i familiari che le condividono con una mia Casa. */
export function usePresenti() {
  const { user } = useAuth();
  const { agendas, agendasReady } = useData();
  const uid = user?.uid;
  const [ore, setOre] = useState<Record<string, OreSettings | null>>({});
  const [retry, setRetry] = useState(0);

  const names = useMemo(() => {
    const map = new Map<string, string>();
    for (const a of agendas) if (!isWorkSpace(a) && !a.pending) for (const m of a.members) if (m !== uid) map.set(m, a.memberNames[m] ?? 'Familiare');
    return map;
  }, [agendas, uid]);
  const ids = uid && agendasReady ? [uid, ...[...names.keys()].sort()].join(',') : '';

  useEffect(() => {
    if (!ids) return;
    const list = ids.split(',');
    setOre((prev) => Object.fromEntries(Object.entries(prev).filter(([id]) => list.includes(id))));
    let failed = false;
    const unsubs = list.map((id) =>
      subscribeOre(
        id,
        (s) => setOre((prev) => ({ ...prev, [id]: s })),
        // Non condivise con me: nessun errore da mostrare, si riprova quando l'app torna in primo piano.
        () => {
          failed = true;
          setOre((prev) => ({ ...prev, [id]: null }));
        },
      ),
    );
    const onVisible = () => failed && document.visibilityState === 'visible' && setRetry((n) => n + 1);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      unsubs.forEach((u) => u());
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [ids, retry]);

  const presenti = useMemo<Presente[]>(
    () =>
      ids
        .split(',')
        .filter((id) => ore[id]?.enabled)
        .map((id) => ({ uid: id, name: id === uid ? 'Tu' : (names.get(id) ?? 'Familiare'), mine: id === uid, ore: ore[id]! })),
    [ids, ore, names, uid],
  );
  return { presenti, mine: uid ? (ore[uid] ?? null) : null, ready: !!uid && uid in ore };
}

/** Turni del mese (YYYY-MM) più quello in corso, che può essere iniziato il mese prima. */
export function useTurni(uid: string, month: string) {
  const [data, setData] = useState<{ key: string; turni: Turno[] } | null>(null);
  const [open, setOpen] = useState<Turno | null | undefined>(undefined);
  const [error, setError] = useState<Error | null>(null);
  const key = `${uid}:${month}`;

  useEffect(() => {
    setError(null);
    return subscribeMonth(uid, month, (turni) => setData({ key, turni }), setError);
  }, [uid, month, key]);
  useEffect(() => {
    setOpen(undefined);
    return subscribeOpen(uid, setOpen, setError);
  }, [uid]);

  const closed = data?.key === key ? data.turni : null;
  const turni = useMemo(() => [...(open && open.date.startsWith(month) ? [open] : []), ...(closed ?? [])], [closed, open, month]);
  return { turni, open: open ?? null, loading: !error && (!closed || open === undefined), error };
}
