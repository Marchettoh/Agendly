import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Bell, CalendarClock, CalendarDays, Check, Clock, Eye, Lock, Pencil, Repeat, RotateCcw, Tag, Trash2, UserRound } from 'lucide-react';
import { SpaceIcon } from '../components/Spaces';
import { assigneeNames, canDeleteItem, canEditItem, spaceKind } from '../lib/spaces';
import { PageHeader } from '../components/PageHeader';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { PriorityBadge, StatusBadge } from '../components/ui/Badges';
import { EmptyState } from '../components/ui/EmptyState';
import { PageLoader } from '../components/ui/Spinner';
import { Sheet } from '../components/ui/Sheet';
import { MoveSheet } from '../components/MoveSheet';
import { CategoryIcon } from '../components/CategoryIcon';
import { Comments } from '../components/Comments';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import { useToast } from '../contexts/ToastContext';
import { useItemActions } from '../hooks/useItemActions';
import { deleteItem, setItemStatus, skipOccurrence } from '../lib/items';
import { describeRule } from '../lib/rule';
import { errorMessage } from '../lib/errors';
import { CATEGORY_LABELS, STATUSES, STATUS_LABELS, TYPE_LABELS, remindersLabel } from '../lib/labels';
import { isOverdue } from '../lib/selectors';
import { capitalize, formatDateKey, formatInTz, relativeDayLabel } from '../lib/time';
import type { ReactNode } from 'react';
import type { Status } from '../lib/types';

function Row({ icon, label, children }: { icon: ReactNode; label: string; children: ReactNode }) {
  return (
    <div className="flex items-start gap-3 py-3">
      <span className="mt-0.5 text-slate-400">{icon}</span>
      <div className="min-w-0 flex-1">
        <p className="text-xs font-medium uppercase tracking-wide text-slate-400">{label}</p>
        <div className="mt-0.5 text-[15px] text-ink dark:text-slate-100">{children}</div>
      </div>
    </div>
  );
}

export default function ItemDetailPage() {
  const { id = '' } = useParams();
  const { user } = useAuth();
  const { getItem, itemsLoading, timezone, agendaName, getAgenda } = useData();
  const toast = useToast();
  const navigate = useNavigate();
  const { toggle, move, busyId } = useItemActions();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [moving, setMoving] = useState(false);
  const [deleting, setDeleting] = useState<'one' | 'all' | null>(null);
  const [params] = useSearchParams();
  const item = getItem(id);

  if (itemsLoading) return <PageLoader />;
  if (!item)
    return (
      <>
        <PageHeader title="Dettaglio" back />
        <EmptyState icon={<CalendarDays className="h-8 w-8" />} title="Impegno non trovato" text="Potrebbe essere stato eliminato." action={<Link to="/oggi"><Button>Torna a Oggi</Button></Link>} />
      </>
    );

  const done = item.status === 'completato';
  const recurring = item.recurrence !== 'none';
  // Occorrenza aperta dall'agenda (per le serie): di default quella corrente
  const occDate = recurring && params.get('data') && params.get('data')! >= item.date ? params.get('data')! : item.date;
  const overdue = isOverdue(item, timezone);
  const agenda = getAgenda(item.agendaId);
  const kind = item.agendaId ? spaceKind(agenda) : null;
  const editable = canEditItem(item, agenda, user?.uid);
  const deletable = canDeleteItem(item, agenda, user?.uid);
  const names = assigneeNames(item, agenda, user?.uid);

  const changeStatus = async (s: Status) => {
    if (!user) return;
    try {
      const next = await setItemStatus(user.uid, item, s);
      toast.success(next ? `Completato. Prossima volta: ${relativeDayLabel(next, timezone).toLowerCase()}` : `Stato: ${STATUS_LABELS[s]}`);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const remove = async (which: 'one' | 'all') => {
    if (!user) return;
    setDeleting(which);
    try {
      if (which === 'one' && recurring) {
        const r = await skipOccurrence(user.uid, item, occDate);
        toast.success(r === 'deleted' ? 'Impegno eliminato' : `Eliminato solo ${relativeDayLabel(occDate, timezone).toLowerCase()}`);
        if (r === 'deleted') navigate('/oggi', { replace: true });
        else navigate(-1);
      } else {
        await deleteItem(user.uid, item);
        toast.success('Impegno eliminato');
        navigate('/oggi', { replace: true });
      }
    } catch (e) {
      toast.error(errorMessage(e));
      setDeleting(null);
    }
  };

  return (
    <>
      <PageHeader
        title={TYPE_LABELS[item.type]}
        back
        actions={
          editable ? (
            <Link to={`/voce/${item.id}/modifica`} aria-label="Modifica" className="rounded-full p-2 text-brand hover:bg-brand-light dark:hover:bg-blue-500/10">
              <Pencil className="h-5 w-5" />
            </Link>
          ) : undefined
        }
      />

      {item.priority === 'urgente' && !done && (
        <div className="mb-4 rounded-2xl bg-urgent px-4 py-3 text-sm font-semibold text-white">Priorità urgente{overdue ? ' · scaduto' : ''}</div>
      )}

      <Card className="mb-4 p-5">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <PriorityBadge priority={item.priority} />
          <StatusBadge status={item.status} />
          {overdue && <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-700 dark:bg-amber-500/15 dark:text-amber-300">In ritardo</span>}
        </div>
        <h2 className={`text-2xl font-bold tracking-tight text-brand-dark dark:text-white ${done ? 'line-through opacity-70' : ''}`}>{item.title}</h2>
        {item.description && <p className="mt-2 whitespace-pre-wrap text-[15px] text-slate-600 dark:text-slate-300">{item.description}</p>}

        <div className="mt-3 divide-y divide-slate-100 dark:divide-night-border">
          <Row icon={<CalendarDays className="h-5 w-5" />} label={item.type === 'evento' ? 'Data' : 'Scadenza'}>
            {capitalize(formatDateKey(occDate, 'EEEE d MMMM yyyy'))}
          </Row>
          <Row icon={<Clock className="h-5 w-5" />} label="Ora">
            {item.time ? `${item.time}${item.timezone !== timezone ? ` (${item.timezone})` : ''}` : 'In giornata, senza orario'}
            {item.timezone !== timezone && item.time && <span className="block text-sm text-slate-500">Nel tuo fuso: {formatInTz(item.startAt, timezone, 'HH:mm')}</span>}
          </Row>
          {item.endAt && (
            <Row icon={<Clock className="h-5 w-5" />} label="Fine">
              {capitalize(formatInTz(item.endAt, timezone, item.endTime ? (item.endDate ? "EEEE d MMMM 'alle' HH:mm" : 'HH:mm') : 'EEEE d MMMM yyyy'))}
            </Row>
          )}
          <Row icon={<SpaceIcon kind={kind ?? 'personale'} className="h-5 w-5" />} label={kind === 'lavoro' ? 'Spazio Lavoro' : kind === 'casa' ? 'Spazio Casa' : 'Agenda'}>
            {agendaName(item.agendaId) ?? 'Personale'}
            {item.createdByName && <span className="block text-sm text-slate-500">Aggiunto da {item.createdByName}</span>}
            {!kind && <span className="block text-sm text-slate-500">Privato: lo vedi solo tu.</span>}
          </Row>
          {kind === 'lavoro' && (
            <>
              {item.visibility !== 'team' && names.length > 0 && (
                <Row icon={<UserRound className="h-5 w-5" />} label="Assegnato a">
                  {names.join(', ')}
                </Row>
              )}
              <Row icon={item.visibility === 'team' ? <Eye className="h-5 w-5" /> : <Lock className="h-5 w-5" />} label="Chi lo vede">
                {item.visibility === 'team' ? 'Tutto il team' : 'Gli assegnatari e i titolari'}
              </Row>
            </>
          )}
          <Row icon={<CategoryIcon category={item.category} className="h-5 w-5" />} label="Categoria">
            {CATEGORY_LABELS[item.category]}
          </Row>
          <Row icon={<Bell className="h-5 w-5" />} label="Promemoria">
            {remindersLabel(item.reminderMinutes, item.extraReminders)}
            {item.remindAt && <span className="block text-sm text-slate-500">Prossimo avviso: {formatInTz(item.remindAt, timezone, "EEE d MMM 'alle' HH:mm")}</span>}
          </Row>
          <Row icon={<Repeat className="h-5 w-5" />} label="Ripetizione">
            {describeRule(item, item.anchorDate ?? item.date)}
            {recurring && editable && (
              <Link to={`/voce/${item.id}/modifica?data=${occDate}&solo=1`} className="mt-1 block text-sm font-semibold text-brand hover:underline">
                Modifica solo questa volta
              </Link>
            )}
          </Row>
          <Row icon={<Tag className="h-5 w-5" />} label="Stato">
            <div className="mt-1 flex flex-wrap gap-2">
              {STATUSES.map((s) => (
                <button
                  key={s}
                  onClick={() => changeStatus(s)}
                  disabled={s === item.status || !editable}
                  className={`h-9 rounded-full border px-3 text-sm font-medium transition ${!editable && s !== item.status ? 'opacity-50' : ''} ${s === item.status ? 'border-brand bg-brand text-white' : 'border-slate-200 text-slate-600 hover:border-brand dark:border-night-border dark:text-slate-300'}`}
                >
                  {STATUS_LABELS[s]}
                </button>
              ))}
            </div>
          </Row>
        </div>
      </Card>

      {agenda && <Comments agenda={agenda} itemId={item.id} />}

      {!editable && (
        <p className="mb-4 rounded-2xl bg-slate-100 px-4 py-3 text-sm text-slate-600 dark:bg-white/5 dark:text-slate-300">
          Questo impegno è gestito dal titolare: puoi consultarlo ma non modificarlo.
        </p>
      )}

      {editable && (
      <div className="grid gap-2 sm:grid-cols-2">
        <Button size="lg" variant={done ? 'outline' : 'success'} icon={done ? <RotateCcw className="h-5 w-5" /> : <Check className="h-5 w-5" />} loading={busyId === item.id} onClick={() => toggle(item)}>
          {done ? 'Segna come da fare' : recurring ? 'Completa questa occorrenza' : 'Completa'}
        </Button>
        <Button size="lg" variant="secondary" icon={<CalendarClock className="h-5 w-5" />} onClick={() => setMoving(true)}>
          Sposta data
        </Button>
        {deletable && (
          <Button size="lg" variant="ghost" className="text-urgent hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-500/10 sm:col-span-2" icon={<Trash2 className="h-5 w-5" />} onClick={() => setConfirmDelete(true)}>
            Elimina
          </Button>
        )}
      </div>
      )}

      <MoveSheet item={moving ? item : null} timezone={timezone} onClose={() => setMoving(false)} onMove={move} />
      <Sheet open={confirmDelete} onClose={() => setConfirmDelete(false)} title="Eliminare questo impegno?">
        {recurring ? (
          <div className="space-y-3">
            <p className="text-sm text-slate-600 dark:text-slate-300">“{item.title}” si ripete. Cosa vuoi eliminare?</p>
            <Button variant="outline" size="lg" block loading={deleting === 'one'} onClick={() => remove('one')}>
              Solo {relativeDayLabel(occDate, timezone).toLowerCase()} ({formatDateKey(occDate, 'd MMM')})
            </Button>
            <Button variant="danger" size="lg" block loading={deleting === 'all'} onClick={() => remove('all')}>
              Tutta la serie
            </Button>
            <Button variant="ghost" size="lg" block onClick={() => setConfirmDelete(false)}>
              Annulla
            </Button>
          </div>
        ) : (
          <>
            <p className="mb-5 text-sm text-slate-600 dark:text-slate-300">“{item.title}” verrà eliminato definitivamente.</p>
            <div className="flex gap-3">
              <Button variant="ghost" size="lg" block onClick={() => setConfirmDelete(false)}>
                Annulla
              </Button>
              <Button variant="danger" size="lg" block loading={deleting === 'all'} onClick={() => remove('all')}>
                Elimina
              </Button>
            </div>
          </>
        )}
      </Sheet>
    </>
  );
}
