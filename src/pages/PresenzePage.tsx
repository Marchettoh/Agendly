import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Clock, Plus, Settings } from 'lucide-react';
import clsx from 'clsx';
import { PageHeader } from '../components/PageHeader';
import { Bar, OreForm, PunchPanel, TurnoSheet } from '../components/Presenze';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { ChipGroup } from '../components/ui/Chips';
import { EmptyState } from '../components/ui/EmptyState';
import { Sheet } from '../components/ui/Sheet';
import { PageLoader } from '../components/ui/Spinner';
import { useNow } from '../hooks/useNow';
import { usePresenti, useTurni, type Presente } from '../hooks/usePresenze';
import { formatDelta, formatMinutes, isForgotten, monthSummary, type DaySummary, type Turno } from '../lib/presenze';
import { addMonthsKey, capitalize, formatDateKey, toDateKey, toTimeKey } from '../lib/time';

function DayBadge({ day, now }: { day: DaySummary; now: Date }) {
  const open = day.turni.find((t) => !t.end);
  if (open && isForgotten(open, now)) return <span className="rounded-full bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-800 dark:bg-amber-500/15 dark:text-amber-200">Da completare</span>;
  if (day.running) return <span className="rounded-full bg-brand-light px-2.5 py-1 text-xs font-semibold text-brand dark:bg-blue-500/15 dark:text-blue-300">{open ? 'In corso' : 'Finora'}</span>;
  return (
    <span
      className={clsx(
        'rounded-full px-2.5 py-1 text-xs font-semibold tabular-nums',
        day.ok ? 'bg-green-50 text-green-700 dark:bg-green-500/15 dark:text-green-300' : 'bg-amber-50 text-amber-800 dark:bg-amber-500/15 dark:text-amber-200',
      )}
    >
      {formatDelta(day.delta)}
    </span>
  );
}

function Mese({ persona }: { persona: Presente }) {
  const { ore } = persona;
  const now = useNow();
  const today = toDateKey(now, ore.timezone);
  const thisMonth = today.slice(0, 7);
  const [month, setMonth] = useState(thisMonth);
  const [editing, setEditing] = useState<{ turno: Turno | null } | null>(null);
  const current = useTurni(persona.uid, thisMonth);
  const { turni, loading, error } = useTurni(persona.uid, month);
  const m = monthSummary(turni, ore, today, now);
  const time = (d: Date) => toTimeKey(d, ore.timezone);

  if (error) return <p className="rounded-xl bg-red-50 px-4 py-3 text-sm text-urgent dark:bg-red-500/10">Le ore non sono disponibili. Riprova tra poco.</p>;
  if (current.loading) return <PageLoader />;

  return (
    <>
      <Card className="mb-6 p-5">
        <PunchPanel persona={persona} turni={current.turni} open={current.open} now={now} />
      </Card>

      <div className="mb-3 flex items-center justify-between">
        <button onClick={() => setMonth(addMonthsKey(`${month}-01`, -1).slice(0, 7))} aria-label="Mese precedente" className="rounded-full p-2 text-slate-500 hover:bg-slate-100 dark:hover:bg-white/5">
          <ChevronLeft className="h-5 w-5" />
        </button>
        <h2 className="text-base font-semibold text-brand-dark dark:text-slate-100">{capitalize(formatDateKey(`${month}-01`, 'MMMM yyyy'))}</h2>
        <button
          onClick={() => setMonth(addMonthsKey(`${month}-01`, 1).slice(0, 7))}
          disabled={month >= thisMonth}
          aria-label="Mese successivo"
          className="rounded-full p-2 text-slate-500 hover:bg-slate-100 disabled:opacity-30 dark:hover:bg-white/5"
        >
          <ChevronRight className="h-5 w-5" />
        </button>
      </div>

      {loading ? (
        <PageLoader />
      ) : (
        <>
          <Card className="mb-4 p-5">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <p className="whitespace-nowrap text-2xl font-bold tabular-nums text-brand-dark dark:text-white">
                {formatMinutes(m.minutes)} <span className="text-base font-medium text-slate-500 dark:text-slate-400">su {formatMinutes(ore.monthMinutes)}</span>
              </p>
              <p className="text-sm text-slate-500 dark:text-slate-400">{m.missing ? `mancano ${formatMinutes(m.missing)}` : 'obiettivo raggiunto'}</p>
            </div>
            <Bar value={m.minutes} max={ore.monthMinutes} className="mt-2 bg-slate-100 dark:bg-white/10" />
            {m.closedDays > 0 && (
              <dl className="mt-4 grid grid-cols-2 gap-3 border-t border-slate-100 pt-4 text-sm dark:border-night-border">
                <div>
                  <dt className="text-slate-500 dark:text-slate-400">Giorni da {formatMinutes(ore.dayMinutes)}</dt>
                  <dd className="text-lg font-semibold tabular-nums text-ink dark:text-slate-100">
                    {m.okDays} su {m.closedDays}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500 dark:text-slate-400">Differenza sui giorni lavorati</dt>
                  <dd className={clsx('text-lg font-semibold tabular-nums', m.balance < 0 ? 'text-amber-700 dark:text-amber-300' : 'text-green-700 dark:text-green-300')}>{formatDelta(m.balance)}</dd>
                </div>
              </dl>
            )}
          </Card>

          {m.days.length === 0 ? (
            <EmptyState icon={<Clock className="h-8 w-8" />} title="Nessun turno in questo mese" />
          ) : (
            <ul className="space-y-2">
              {m.days.map((d) => (
                <li key={d.date}>
                  <Card className="p-4">
                    <div className="flex items-center gap-3">
                      <p className="min-w-0 flex-1 truncate font-medium text-ink dark:text-slate-100">{capitalize(formatDateKey(d.date, 'EEEE d'))}</p>
                      <p className="font-semibold tabular-nums text-ink dark:text-slate-100">{formatMinutes(d.minutes)}</p>
                      <DayBadge day={d} now={now} />
                    </div>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {d.turni.map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => setEditing({ turno: t })}
                          aria-label={`Correggi il turno delle ${time(t.start)}`}
                          className="h-9 rounded-full border border-slate-200 px-3 text-sm tabular-nums text-slate-600 transition hover:border-brand hover:text-brand dark:border-night-border dark:text-slate-300"
                        >
                          {time(t.start)} – {t.end ? time(t.end) : isForgotten(t, now) ? 'manca l’uscita' : 'adesso'}
                        </button>
                      ))}
                    </div>
                  </Card>
                </li>
              ))}
            </ul>
          )}
          <Button block variant="outline" className="mt-4" icon={<Plus className="h-5 w-5" />} onClick={() => setEditing({ turno: null })}>
            Aggiungi un turno a mano
          </Button>
        </>
      )}

      <TurnoSheet
        open={!!editing}
        onClose={() => setEditing(null)}
        persona={persona}
        turno={editing?.turno ?? null}
        others={month === thisMonth ? turni : [...turni, ...current.turni]}
        date={month === thisMonth ? today : `${month}-01`}
      />
    </>
  );
}

export default function PresenzePage() {
  const { presenti, mine, ready } = usePresenti();
  const [params, setParams] = useSearchParams();
  const [settings, setSettings] = useState(false);
  const persona = presenti.find((p) => p.uid === params.get('di')) ?? presenti[0];
  // Chi vede solo le ore di un familiare può comunque attivare le proprie.
  const canSetup = persona && (persona.mine || !mine?.enabled);

  return (
    <>
      <PageHeader
        title="Presenze"
        subtitle={persona && !persona.mine ? `Ore di lavoro di ${persona.name}` : 'Entrate, uscite e ore di lavoro'}
        back
        actions={
          canSetup && (
            <button onClick={() => setSettings(true)} aria-label="Impostazioni delle presenze" className="rounded-full p-2 text-brand-dark hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/5">
              <Settings className="h-5 w-5" />
            </button>
          )
        }
      />
      {!ready ? (
        <PageLoader />
      ) : persona ? (
        <>
          {presenti.length > 1 && (
            <div className="mb-4">
              <ChipGroup scroll value={persona.uid} onChange={(di) => setParams({ di }, { replace: true })} options={presenti.map((p) => ({ value: p.uid, label: p.mine ? 'Le mie ore' : p.name }))} />
            </div>
          )}
          <Mese key={persona.uid} persona={persona} />
        </>
      ) : (
        <Card className="p-5">
          <p className="mb-4 text-sm text-slate-600 dark:text-slate-300">
            Segna entrata e uscita con un tocco: Agendly conta le ore e ti dice se raggiungi quelle previste. Per la pausa segna l’uscita e poi una nuova entrata.
          </p>
          <OreForm current={mine} />
        </Card>
      )}
      <Sheet open={settings} onClose={() => setSettings(false)} title="Le mie ore di lavoro">
        <OreForm current={mine} onSaved={() => setSettings(false)} />
      </Sheet>
    </>
  );
}
