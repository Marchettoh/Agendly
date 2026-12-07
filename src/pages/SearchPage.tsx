import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Search, SearchX } from 'lucide-react';
import { PageHeader } from '../components/PageHeader';
import { ItemCard } from '../components/ItemCard';
import { MoveSheet } from '../components/MoveSheet';
import { EmptyState } from '../components/ui/EmptyState';
import { Input } from '../components/ui/Field';
import { useData } from '../contexts/DataContext';
import { useItemActions } from '../hooks/useItemActions';
import { searchItems } from '../lib/search';
import { todayKey } from '../lib/time';
import type { Item } from '../lib/types';

export default function SearchPage() {
  const { items, timezone, agendaName } = useData();
  const { toggle, move, busyId } = useItemActions();
  const [moving, setMoving] = useState<Item | null>(null);
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get('q') ?? '');
  const today = todayKey(timezone);
  const hits = useMemo(() => searchItems(items, q, agendaName, today).slice(0, 100), [items, q, agendaName, today]);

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
        <EmptyState icon={<SearchX className="h-8 w-8" />} title="Nessun risultato" text={`Niente che corrisponda a “${q.trim()}”.`} />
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
        </>
      )}
      <MoveSheet item={moving} timezone={timezone} onClose={() => setMoving(null)} onMove={move} />
    </>
  );
}
