import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { History, Search, SearchX } from 'lucide-react';
import { Button } from '../components/ui/Button';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { fetchOlderItems } from '../lib/items';
import { concernsMe, isTitolare, isWorkSpace } from '../lib/spaces';
import { errorMessage } from '../lib/errors';
import { PageHeader } from '../components/PageHeader';
import { ItemCard } from '../components/ItemCard';
import { MoveSheet } from '../components/MoveSheet';
import { EmptyState } from '../components/ui/EmptyState';
import { Input } from '../components/ui/Field';
import { useData } from '../contexts/DataContext';
import { useItemActions } from '../hooks/useItemActions';
import { searchItems } from '../lib/search';
import { formatDateKey, todayKey } from '../lib/time';
import type { Item } from '../lib/types';

export default function SearchPage() {
  const { items, timezone, agendaName, agendas, historyCutoff, fullHistory } = useData();
  const { user } = useAuth();
  const toast = useToast();
  const [older, setOlder] = useState<Item[] | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const { toggle, move, busyId } = useItemActions();
  const [moving, setMoving] = useState<Item | null>(null);
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get('q') ?? '');
  const today = todayKey(timezone);
  const all = useMemo(() => {
    if (!older) return items;
    const ids = new Set(items.map((i) => i.id));
    return [...items, ...older.filter((i) => !ids.has(i.id))];
  }, [items, older]);
  const hits = useMemo(() => searchItems(all, q, agendaName, today).slice(0, 100), [all, q, agendaName, today]);

  /** Lo storico più vecchio non è in memoria: si legge una volta, con le stesse regole di visibilità. */
  const loadOlder = async () => {
    if (!user) return;
    setLoadingOlder(true);
    try {
      const ready = agendas.filter((a) => !a.pending);
      const list = await fetchOlderItems(
        user.uid,
        historyCutoff,
        ready.map((a) => ({ id: a.id, mode: isWorkSpace(a) && !isTitolare(a, user.uid) ? 'dipendente' : 'tutto' })),
      );
      // Come in Oggi e Agenda: degli spazi Lavoro solo gli impegni che riguardano me.
      const work = new Set(ready.filter(isWorkSpace).map((a) => a.id));
      setOlder(list.filter((i) => !i.agendaId || !work.has(i.agendaId) || concernsMe(i, user.uid)));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setLoadingOlder(false);
    }
  };

  const olderBox = q.trim() && !older && (
    <div className="mt-4 rounded-2xl bg-slate-100 px-4 py-3 text-sm text-slate-600 dark:bg-white/5 dark:text-slate-300">
      {fullHistory ? (
        <>
          <p className="mb-2">La ricerca include gli impegni dal {formatDateKey(historyCutoff, 'd MMMM yyyy')} in poi.</p>
          <Button size="sm" variant="outline" icon={<History className="h-4 w-4" />} loading={loadingOlder} onClick={loadOlder}>
            Cerca anche nei più vecchi
          </Button>
        </>
      ) : (
        <p>
          Il piano Gratis conserva lo storico degli ultimi 12 mesi.{' '}
          <Link to="/piano" className="font-semibold text-brand hover:underline">
            Vedi i piani
          </Link>
        </p>
      )}
    </div>
  );

  const onChange = (v: string) => {
    setQ(v);
    setParams(v ? { q: v } : {}, { replace: true });
  };

  return (
    <>
      <PageHeader title="Cerca" back />
      <div className="mb-4">
        <Input
          type="search"
          autoFocus
          enterKeyHint="search"
          aria-label="Cerca negli impegni"
          placeholder="Titolo, note, spazio, persona…"
          icon={<Search className="h-5 w-5" />}
          value={q}
          onChange={(e) => onChange(e.target.value)}
        />
      </div>
      {!q.trim() ? (
        <p className="text-sm text-slate-500 dark:text-slate-400">Cerca tra tutti i tuoi impegni, anche quelli di Casa e Lavoro.</p>
      ) : hits.length === 0 ? (
        <>
          <EmptyState icon={<SearchX className="h-8 w-8" />} title="Nessun risultato" text={`Niente che corrisponda a “${q.trim()}”.`} />
          {olderBox}
        </>
      ) : (
        <>
          <p className="mb-2 text-sm text-slate-500 dark:text-slate-400">{hits.length === 1 ? '1 risultato' : `${hits.length} risultati`}</p>
          <div className="space-y-2">
            {hits.map(({ item }) => (
              <ItemCard
                key={item.id}
                occurrence={{ item, date: item.date, startAt: item.startAt, isRecurringInstance: false }}
                timezone={timezone}
                showDate
                busy={busyId === item.id}
                onToggle={() => toggle(item)}
                onMove={() => setMoving(item)}
              />
            ))}
          </div>
          {olderBox}
        </>
      )}
      <MoveSheet item={moving} timezone={timezone} onClose={() => setMoving(null)} onMove={move} />
    </>
  );
}
