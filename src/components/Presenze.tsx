import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight, LogIn, LogOut, Pencil, Trash2, TriangleAlert } from 'lucide-react';
import clsx from 'clsx';
import { Card } from './ui/Card';
import { Button } from './ui/Button';
import { Sheet } from './ui/Sheet';
import { Input, Select } from './ui/Field';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import { useToast } from '../contexts/ToastContext';
import { useNow } from '../hooks/useNow';
import { usePresenti, useTurni, type Presente } from '../hooks/usePresenze';
import { errorMessage } from '../lib/errors';
import { isWorkSpace } from '../lib/spaces';
import { formatDateKey, toDateKey, toTimeKey } from '../lib/time';
import {
  DEFAULT_ORE,
  OPEN_ID,
  addTurno,
  clockIn,
  clockOut,
  deleteTurno,
  formatMinutes,
  isForgotten,
  monthSummary,
  parseTurno,
  saveOre,
  turnoProblem,
  updateTurno,
  type Author,
  type OreSettings,
  type Turno,
} from '../lib/presenze';

/** Chi sta usando l'app: firma le timbrature, anche quelle fatte per un familiare. */
function useAuthor(): Author {
  const { user } = useAuth();
  const { profile } = useData();
  return { uid: user?.uid ?? '', name: profile?.displayName || user?.displayName || user?.email?.split('@')[0] || '' };
}

export function Bar({ value, max, className }: { value: number; max: number; className?: string }) {
  const pct = Math.min(100, Math.round((value / max) * 100));
  return (
    <div className={clsx('h-2 overflow-hidden rounded-full', className)} role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
      <div className={clsx('h-full rounded-full transition-all duration-500', pct >= 100 ? 'bg-success' : 'bg-brand')} style={{ width: `${pct}%` }} />
    </div>
  );
}

/** Stato di oggi e pulsante Entrata/Uscita. */
export function PunchPanel({ persona, turni, open, now }: { persona: Presente; turni: Turno[]; open: Turno | null; now: Date }) {
  const { ore } = persona;
  const me = useAuthor();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const today = toDateKey(now, ore.timezone);
  const forgotten = !!open && isForgotten(open, now);
  const day = monthSummary(turni, ore, today, now).days.find((d) => d.date === (open && !forgotten ? open.date : today));
  const minutes = day?.minutes ?? 0;
  const time = (d: Date) => toTimeKey(d, ore.timezone);
  const signedBy = (by: string | null, name: string | null) => (by && by !== persona.uid ? ` (segnata da ${by === me.uid ? 'te' : name || 'un familiare'})` : '');
  const last = day?.turni.filter((t) => t.end).pop();

  const punch = async () => {
    if (forgotten) return setEditing(true);
    setBusy(true);
    try {
      const at = new Date();
      if (open) {
        await clockOut(persona.uid, open, ore.timezone, me, at);
        toast.success(`Uscita segnata alle ${time(at)}`);
      } else {
        await clockIn(persona.uid, ore.timezone, me, at);
        toast.success(`Entrata segnata alle ${time(at)}`);
      }
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {forgotten && open ? (
        <p className="flex items-start gap-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-200" role="alert">
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            Manca l’uscita di {formatDateKey(open.date)}, entrata alle {time(open.start)}. Scrivi a che ora è finito il turno: finché manca, quelle ore non vengono contate.
          </span>
        </p>
      ) : (
        <div>
          <div className="flex items-baseline justify-between gap-3">
            <p className="text-3xl font-bold tabular-nums tracking-tight text-brand-dark dark:text-white">{formatMinutes(minutes)}</p>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              {minutes >= ore.dayMinutes ? `${formatMinutes(ore.dayMinutes)} raggiunte` : `mancano ${formatMinutes(ore.dayMinutes - minutes)}`}
            </p>
          </div>
          <Bar value={minutes} max={ore.dayMinutes} className="mt-2 bg-slate-100 dark:bg-white/10" />
          <p className="mt-2 flex items-center gap-1 text-sm text-slate-500 dark:text-slate-400">
            <span>
              {open
                ? `Entrata alle ${time(open.start)}${signedBy(open.startBy, open.startByName)}`
                : last?.end
                  ? `Ultima uscita alle ${time(last.end)}${signedBy(last.endBy, last.endByName)}`
                  : 'Nessuna entrata segnata oggi'}
            </span>
            {open && (
              <button type="button" onClick={() => setEditing(true)} aria-label="Correggi l’entrata" className="rounded-full p-2 text-slate-400 hover:bg-slate-100 hover:text-brand dark:hover:bg-white/5">
                <Pencil className="h-4 w-4" />
              </button>
            )}
          </p>
        </div>
      )}
      <Button
        block
        size="lg"
        variant={open ? 'danger' : 'success'}
        icon={forgotten ? <Pencil className="h-5 w-5" /> : open ? <LogOut className="h-5 w-5" /> : <LogIn className="h-5 w-5" />}
        loading={busy}
        onClick={punch}
      >
        {forgotten ? 'Scrivi l’uscita' : open ? 'Uscita' : 'Entrata'}
      </Button>
      <TurnoSheet open={editing} onClose={() => setEditing(false)} persona={persona} turno={open} others={turni} />
    </div>
  );
}

/** Aggiunge o corregge un turno a mano. Senza `turno` ne crea uno nuovo. */
export function TurnoSheet({ open, onClose, persona, turno, others, date }: { open: boolean; onClose: () => void; persona: Presente; turno: Turno | null; others: Turno[]; date?: string }) {
  const tz = persona.ore.timezone;
  const me = useAuthor();
  const toast = useToast();
  const [form, setForm] = useState({ date: '', from: '', to: '' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const running = turno?.id === OPEN_ID;

  const turnoId = turno?.id;
  useEffect(() => {
    if (!open) return;
    setError(null);
    setForm({
      date: turno?.date ?? date ?? toDateKey(new Date(), tz),
      from: turno ? toTimeKey(turno.start, tz) : '',
      to: turno?.end ? toTimeKey(turno.end, tz) : '',
    });
    // Solo all'apertura: un aggiornamento in arrivo non deve cancellare ciò che si sta scrivendo.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, turnoId]);

  const run = async (write: () => Promise<void>, done: string) => {
    setBusy(true);
    try {
      await write();
      toast.success(done);
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const save = () => {
    if (!form.date || !form.from || (!form.to && !running)) return setError('Scrivi giorno, entrata e uscita.');
    const { start, end: parsed } = parseTurno(form.date, form.from, form.to || form.from, tz);
    const end = form.to ? parsed : null;
    const problem = turnoProblem(start, end, others.filter((t) => t.id !== turno?.id), new Date());
    if (problem) return setError(problem);
    return run(
      () =>
        !turno
          ? addTurno(persona.uid, tz, me, start, end!)
          : running && end
            ? clockOut(persona.uid, turno, tz, me, end, start)
            : updateTurno(persona.uid, turno.id, tz, me, start, end),
      turno ? 'Orari aggiornati' : 'Turno aggiunto',
    );
  };

  return (
    <Sheet open={open} onClose={onClose} title={turno ? 'Correggi gli orari' : 'Aggiungi un turno'}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Input label="Giorno" type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
        <div className="grid grid-cols-2 gap-3">
          <Input label="Entrata" type="time" value={form.from} onChange={(e) => setForm({ ...form, from: e.target.value })} />
          <Input label="Uscita" type="time" value={form.to} onChange={(e) => setForm({ ...form, to: e.target.value })} />
        </div>
        {error ? (
          <p className="text-sm text-urgent" role="alert">
            {error}
          </p>
        ) : (
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {running ? 'Lascia vuota l’uscita se il turno è ancora in corso.' : 'Se l’uscita è dopo mezzanotte, scrivi il giorno dell’entrata.'}
          </p>
        )}
        <Button type="submit" block loading={busy}>
          Salva
        </Button>
        {turno && (
          <Button type="button" block variant="ghost" className="text-urgent dark:text-red-400" icon={<Trash2 className="h-4 w-4" />} disabled={busy} onClick={() => run(() => deleteTurno(persona.uid, turno.id), 'Turno eliminato')}>
            Elimina turno
          </Button>
        )}
      </form>
    </Sheet>
  );
}

/** Attivazione e impostazioni: ore previste e con chi condividerle. */
export function OreForm({ current, onSaved }: { current: OreSettings | null; onSaved?: () => void }) {
  const { user } = useAuth();
  const { agendas, defaultAgendaId, timezone } = useData();
  const toast = useToast();
  const casa = useMemo(() => agendas.filter((a) => !isWorkSpace(a) && !a.pending), [agendas]);
  // Alla prima attivazione si propone la famiglia: la condivisione è comunque visibile e modificabile qui.
  const proposed = casa.find((a) => a.id === defaultAgendaId)?.id ?? casa[0]?.id ?? '';
  const initial = current ? (casa.some((a) => a.id === current.agendaId) ? current.agendaId! : '') : proposed;
  const [agendaChoice, setAgendaChoice] = useState<string | null>(null);
  const agendaId = agendaChoice ?? initial;
  const [day, setDay] = useState(String((current ?? DEFAULT_ORE).dayMinutes / 60));
  const [month, setMonth] = useState(String((current ?? DEFAULT_ORE).monthMinutes / 60));
  const [busy, setBusy] = useState(false);

  const save = async (enabled: boolean) => {
    const dayMinutes = Math.round(Number(day.replace(',', '.')) * 60);
    const monthMinutes = Math.round(Number(month.replace(',', '.')) * 60);
    if (!(dayMinutes > 0 && dayMinutes <= 1440)) return toast.error('Le ore al giorno devono essere tra 1 e 24.');
    if (!(monthMinutes > 0 && monthMinutes <= 44640)) return toast.error('Controlla le ore al mese.');
    setBusy(true);
    try {
      await saveOre(user!.uid, { enabled, agendaId: agendaId || null, dayMinutes, monthMinutes, timezone });
      toast.success(!enabled ? 'Presenze disattivate' : current?.enabled ? 'Impostazioni salvate' : 'Presenze attivate');
      onSaved?.();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        void save(true);
      }}
    >
      <div className="grid grid-cols-2 gap-3">
        <Input label="Ore al giorno" inputMode="decimal" value={day} onChange={(e) => setDay(e.target.value)} />
        <Input label="Ore al mese" inputMode="decimal" value={month} onChange={(e) => setMonth(e.target.value)} />
      </div>
      <Select
        label="Chi può vedere e timbrare"
        value={agendaId}
        onChange={(e) => setAgendaChoice(e.target.value)}
        hint={casa.length ? 'I familiari vedono le ore, possono segnare entrata e uscita al posto tuo e correggere gli orari.' : 'Per condividerle crea prima uno spazio Casa e invita la famiglia.'}
      >
        <option value="">Solo io</option>
        {casa.map((a) => (
          <option key={a.id} value={a.id}>
            Io e {a.name}
          </option>
        ))}
      </Select>
      <p className="text-xs text-slate-500 dark:text-slate-400">
        Se hai importato i turni dal foglio orari, dopo 10 minuti senza entrata arriva una notifica a te e a chi può timbrare.
      </p>
      <Button type="submit" block loading={busy}>
        {current?.enabled ? 'Salva' : 'Attiva le presenze'}
      </Button>
      {current?.enabled && (
        <Button type="button" block variant="ghost" disabled={busy} onClick={() => save(false)}>
          Disattiva (i turni restano salvati)
        </Button>
      )}
    </form>
  );
}

function PresenzaCard({ persona }: { persona: Presente }) {
  const now = useNow();
  const { turni, open, loading, error } = useTurni(persona.uid, toDateKey(now, persona.ore.timezone).slice(0, 7));
  if (loading || error) return null;
  const total = monthSummary(turni, persona.ore, toDateKey(now, persona.ore.timezone), now).minutes;
  return (
    <Card className="mb-6 p-4">
      <Link to={`/presenze?di=${persona.uid}`} className="mb-3 flex items-center gap-2">
        <span className={clsx('h-2.5 w-2.5 rounded-full', open ? 'bg-success' : 'bg-slate-300 dark:bg-slate-600')} />
        <h2 className="min-w-0 flex-1 truncate text-base font-semibold text-ink dark:text-slate-100">{persona.mine ? 'Le mie ore di lavoro' : `Ore di lavoro di ${persona.name}`}</h2>
        <span className="text-sm tabular-nums text-slate-500 dark:text-slate-400">
          {formatMinutes(total)} su {formatMinutes(persona.ore.monthMinutes)}
        </span>
        <ChevronRight className="h-5 w-5 shrink-0 text-slate-400" />
      </Link>
      <PunchPanel persona={persona} turni={turni} open={open} now={now} />
    </Card>
  );
}

/** In Oggi: una card per me e una per ogni familiare che condivide le sue ore. */
export function PresenzeCards() {
  const { presenti } = usePresenti();
  return (
    <>
      {presenti.map((p) => (
        <PresenzaCard key={p.uid} persona={p} />
      ))}
    </>
  );
}
