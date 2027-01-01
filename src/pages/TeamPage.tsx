import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Briefcase, ChevronLeft, ChevronRight, Plus, ShieldCheck, Users } from 'lucide-react';
import clsx from 'clsx';
import { PageHeader } from '../components/PageHeader';
import { ItemCard } from '../components/ItemCard';
import { MoveSheet } from '../components/MoveSheet';
import { ChipGroup } from '../components/ui/Chips';
import { EmptyState } from '../components/ui/EmptyState';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import { useItemActions } from '../hooks/useItemActions';
import { expandOccurrences, isDone, isOverdue } from '../lib/selectors';
import { roleOf, ROLE_LABELS } from '../lib/spaces';
import { addDaysKey, capitalize, formatDateKey, startOfWeekKey, todayKey } from '../lib/time';
import type { Item, Occurrence } from '../lib/types';

const ALL = '__tutti';

/**
 * Pagina dei titolari: tutti gli impegni dello spazio Lavoro, per dipendente e per settimana.
 * Mostra solo dati che le regole Firestore permettono al titolare di leggere: impegni
 * personali e di casa dei dipendenti non arrivano mai qui.
 */
export default function TeamPage() {
  const { user } = useAuth();
  const { managedWork, teamItems, timezone } = useData();
  const { toggle, move, busyId } = useItemActions();
  const [params, setParams] = useSearchParams();
  const [moving, setMoving] = useState<Item | null>(null);
  const today = todayKey(timezone);

  const space = managedWork.find((a) => a.id === params.get('spazio')) ?? managedWork[0];
  const member = params.get('persona') ?? ALL;
  const weekStart = startOfWeekKey(params.get('settimana') ?? today);
  const weekEnd = addDaysKey(weekStart, 6);

  const setParam = (key: string, value: string | null) => {
    const p = new URLSearchParams(params);
    if (value === null) p.delete(key);
    else p.set(key, value);
    setParams(p, { replace: true });
  };

  const all = useMemo(() => (space ? (teamItems[space.id] ?? []) : []), [space, teamItems]);
  const forMember = (m: string) => all.filter((i) => i.visibility === 'team' || (i.assignees ?? []).includes(m));
  const filtered = member === ALL ? all : forMember(member);

  const occurrences = useMemo(() => expandOccurrences(filtered, weekStart, weekEnd), [filtered, weekStart, weekEnd]);
  const byDay = useMemo(() => {
    const m = new Map<string, Occurrence[]>();
    for (const o of occurrences) m.set(o.date, [...(m.get(o.date) ?? []), o]);
    return m;
  }, [occurrences]);

  if (!space)
    return (
      <>
        <PageHeader title="Team" back />
        <EmptyState
          icon={<Briefcase className="h-8 w-8" />}
          title="Nessuno spazio Lavoro da gestire"
          text="La pagina Team è per i titolari: crea lo spazio Lavoro della tua azienda e invita i dipendenti."
          action={
            <Link to="/agende">
              <Button>Vai a Casa e Lavoro</Button>
            </Link>
          }
        />
      </>
    );

  const days: string[] = [];
  for (let d = weekStart; d <= weekEnd; d = addDaysKey(d, 1)) days.push(d);
  const stats = space.members.map((m) => {
    const list = forMember(m).filter((i) => i.visibility !== 'team');
    return {
      uid: m,
      name: m === user?.uid ? 'Tu' : (space.memberNames[m] ?? 'Membro'),
      role: roleOf(space, m),
      week: expandOccurrences(list.filter((i) => !isDone(i)), weekStart, weekEnd).length,
      overdue: list.filter((i) => isOverdue(i, timezone)).length,
    };
  });

  return (
    <>
      <PageHeader
        title="Team"
        subtitle={space.name}
        actions={
          <Link to={`/nuovo?agenda=${space.id}`} aria-label="Assegna impegno" className="rounded-full p-2 text-brand hover:bg-brand-light dark:hover:bg-blue-500/10">
            <Plus className="h-6 w-6" />
          </Link>
        }
      />

      <p className="mb-4 flex items-start gap-2 rounded-2xl bg-indigo-50 px-4 py-3 text-sm text-indigo-900 dark:bg-indigo-500/10 dark:text-indigo-200">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
        Vedi solo gli impegni di lavoro di questo spazio. Gli impegni personali e di casa dei dipendenti sono privati e non sono accessibili.
      </p>

      {managedWork.length > 1 && (
        <div className="mb-4">
          <ChipGroup label="Azienda" value={space.id} onChange={(v) => setParam('spazio', v)} scroll options={managedWork.map((a) => ({ value: a.id, label: a.name }))} />
        </div>
      )}

      <div className="no-scrollbar -mx-4 mb-4 flex gap-2 overflow-x-auto px-4 pb-1">
        {stats.map((s) => (
          <button
            key={s.uid}
            type="button"
            onClick={() => setParam('persona', member === s.uid ? null : s.uid)}
            aria-pressed={member === s.uid}
            className="shrink-0 text-left"
          >
            <Card className={clsx('w-36 p-3 transition', member === s.uid && 'border-indigo-500 ring-2 ring-indigo-500/30')}>
              <p className="truncate font-semibold text-ink dark:text-slate-100">{s.name}</p>
              <p className="text-xs text-slate-500">{ROLE_LABELS[s.role]}</p>
              <p className="mt-2 text-sm text-ink dark:text-slate-200">
                <span className="font-semibold tabular-nums">{s.week}</span> in settimana
              </p>
              <p className={clsx('text-xs', s.overdue ? 'font-semibold text-warning' : 'text-slate-400')}>{s.overdue ? `${s.overdue} in ritardo` : 'Nessun ritardo'}</p>
            </Card>
          </button>
        ))}
      </div>

      <ChipGroup
        value={member}
        onChange={(v) => setParam('persona', v === ALL ? null : v)}
        scroll
        options={[{ value: ALL, label: 'Tutto il team', icon: <Users className="h-4 w-4" /> }, ...stats.map((s) => ({ value: s.uid, label: s.name }))]}
      />

      <div className="my-4 flex items-center justify-between">
        <button onClick={() => setParam('settimana', addDaysKey(weekStart, -7))} aria-label="Settimana precedente" className="rounded-full p-2 text-brand-dark hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/5">
          <ChevronLeft className="h-5 w-5" />
        </button>
        <button onClick={() => setParam('settimana', null)} className="rounded-full px-3 py-1.5 text-sm font-semibold text-brand hover:bg-brand-light dark:hover:bg-blue-500/10">
          {formatDateKey(weekStart, 'd MMM')} – {formatDateKey(weekEnd, 'd MMM yyyy')}
        </button>
        <button onClick={() => setParam('settimana', addDaysKey(weekStart, 7))} aria-label="Settimana successiva" className="rounded-full p-2 text-brand-dark hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/5">
          <ChevronRight className="h-5 w-5" />
        </button>
      </div>

      {occurrences.length === 0 ? (
        <EmptyState
          icon={<Briefcase className="h-8 w-8" />}
          title="Settimana libera"
          text={member === ALL ? 'Nessun impegno di lavoro in questa settimana.' : 'Nessun impegno di lavoro per questa persona in questa settimana.'}
          action={
            <Link to={`/nuovo?agenda=${space.id}`}>
              <Button variant="secondary" icon={<Plus className="h-5 w-5" />}>
                Assegna un impegno
              </Button>
            </Link>
          }
        />
      ) : (
        days
          .filter((d) => byDay.has(d))
          .map((d) => (
            <section key={d} className="mb-5">
              <h2 className={clsx('mb-2 text-sm font-semibold uppercase tracking-wide', d === today ? 'text-brand' : 'text-slate-500 dark:text-slate-400')}>
                {capitalize(formatDateKey(d))}
                {d === today ? ' · oggi' : ''}
              </h2>
              <div className="space-y-2">
                {byDay.get(d)!.map((o) => (
                  <ItemCard key={`${o.item.id}-${o.date}`} occurrence={o} timezone={timezone} busy={busyId === o.item.id} onToggle={() => toggle(o.item)} onMove={() => setMoving(o.item)} />
                ))}
              </div>
            </section>
          ))
      )}
      <MoveSheet item={moving} timezone={timezone} onClose={() => setMoving(null)} onMove={move} />
    </>
  );
}
