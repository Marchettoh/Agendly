import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { AlarmClock, CalendarDays, Check, ChevronDown, Info, ListTodo, Plus, X } from 'lucide-react';
import { SpaceIcon } from '../components/Spaces';
import { Toggle } from '../components/ui/Toggle';
import { canEditItem, isTitolare, isWorkSpace, roleOf, spaceKind, ROLE_LABELS } from '../lib/spaces';
import clsx from 'clsx';
import { PageHeader } from '../components/PageHeader';
import { Button } from '../components/ui/Button';
import { Input, Select, Textarea } from '../components/ui/Field';
import { ChipGroup } from '../components/ui/Chips';
import { PRIORITY_STYLES } from '../components/ui/Badges';
import { CategoryIcon } from '../components/CategoryIcon';
import { PageLoader } from '../components/ui/Spinner';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import { useToast } from '../contexts/ToastContext';
import { createItem, detachOccurrence, toInput, updateItem, type WorkFields } from '../lib/items';
import { reminderLimit } from '../lib/plans';
import { describeRule } from '../lib/rule';
import { weekday } from '../../functions/src/shared/recurrence';
import { errorMessage } from '../lib/errors';
import { waitForNewItemDelivery } from '../lib/messaging';
import {
  CATEGORIES,
  CATEGORY_LABELS,
  PRIORITIES,
  PRIORITY_LABELS,
  RECURRENCES,
  RECURRENCE_LABELS,
  RECURRENCE_UNITS,
  REMINDER_PRESETS,
  WEEKDAYS_SHORT,
  reminderLabel,
  STATUSES,
  STATUS_LABELS,
} from '../lib/labels';
import { addDaysKey, diffDaysKey, todayKey } from '../lib/time';
import type { ItemInput, ItemType } from '../lib/types';

const TYPE_OPTIONS: { value: ItemType; label: string; icon: JSX.Element }[] = [
  { value: 'evento', label: 'Evento', icon: <CalendarDays className="h-4 w-4" /> },
  { value: 'attivita', label: 'Attività', icon: <ListTodo className="h-4 w-4" /> },
  { value: 'promemoria', label: 'Promemoria', icon: <AlarmClock className="h-4 w-4" /> },
];

type ReminderChoice = 'none' | `${number}` | 'custom';
type CustomUnit = 'minuti' | 'ore' | 'giorni';
const UNIT_FACTOR: Record<CustomUnit, number> = { minuti: 1, ore: 60, giorni: 1440 };

function defaults(type: ItemType, date: string): ItemInput {
  return {
    type,
    title: '',
    description: '',
    date,
    time: type === 'evento' ? '09:00' : null,
    endDate: null,
    endTime: null,
    category: 'personale',
    priority: 'media',
    status: 'da_fare',
    reminderMinutes: type === 'attivita' ? null : 15,
    extraReminders: [],
    recurrence: 'none',
    repeatEvery: 1,
    repeatDays: null,
    repeatUntil: null,
  };
}

function plusOneHour(t: string): string {
  const [h, m] = t.split(':').map(Number);
  return `${String(Math.min(23, h + 1)).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function splitCustom(minutes: number): { amount: number; unit: CustomUnit } {
  if (minutes % 1440 === 0) return { amount: minutes / 1440, unit: 'giorni' };
  if (minutes % 60 === 0) return { amount: minutes / 60, unit: 'ore' };
  return { amount: minutes, unit: 'minuti' };
}

export default function ItemFormPage() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const { user } = useAuth();
  const { getItem, itemsLoading, timezone, profile, agendas, defaultAgendaId, agendaName, getAgenda, hasWork, effectivePlan, limitsActive } = useData();
  const toast = useToast();
  const navigate = useNavigate();
  const editing = id ? getItem(id) : undefined;
  // Modifica di una sola occorrenza di una serie: ?data=YYYY-MM-DD&solo=1
  const onlyDate = editing && editing.recurrence !== 'none' && params.get('solo') === '1' ? params.get('data') : null;
  const initialType = (params.get('tipo') as ItemType) || 'evento';

  const [form, setForm] = useState<ItemInput>(() => defaults(initialType, params.get('data') ?? todayKey(timezone)));
  const [hasTime, setHasTime] = useState(initialType === 'evento');
  const [hasEnd, setHasEnd] = useState(false);
  const [agendaChoice, setAgendaChoice] = useState<string>(() => params.get('agenda') ?? defaultAgendaId ?? 'personal');
  const [reminder, setReminder] = useState<ReminderChoice>(initialType === 'attivita' ? 'none' : '15');
  const [custom, setCustom] = useState<{ amount: number; unit: CustomUnit }>({ amount: 2, unit: 'ore' });
  const [showMore, setShowMore] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [loaded, setLoaded] = useState(!id);
  const [assignees, setAssignees] = useState<string[]>(() => (user ? [user.uid] : []));
  const [teamVisible, setTeamVisible] = useState(false);
  const [extra, setExtra] = useState<number[]>([]);
  const [hasUntil, setHasUntil] = useState(false);
  const maxReminders = reminderLimit(effectivePlan);

  useEffect(() => {
    if (!editing || loaded) return;
    const base = toInput(editing);
    const input = onlyDate ? { ...base, date: onlyDate, endDate: base.endDate ? addDaysKey(onlyDate, diffDaysKey(base.endDate, base.date)) : null } : base;
    setForm(input);
    setExtra(input.extraReminders ?? []);
    setHasUntil(!!input.repeatUntil);
    setHasTime(input.time !== null);
    setHasEnd(!!(input.endDate || input.endTime));
    if (input.reminderMinutes === null) setReminder('none');
    else if (REMINDER_PRESETS.some((p) => p.value === input.reminderMinutes)) setReminder(`${input.reminderMinutes}`);
    else {
      setReminder('custom');
      setCustom(splitCustom(input.reminderMinutes));
    }
    setAssignees(editing.assignees?.length ? editing.assignees : user ? [user.uid] : []);
    setTeamVisible(editing.visibility === 'team');
    setShowMore(true);
    setLoaded(true);
  }, [editing, loaded, user, onlyDate]);

  const reminderMinutes = useMemo(() => {
    if (reminder === 'none') return null;
    if (reminder === 'custom') return Math.max(1, Math.round(custom.amount * UNIT_FACTOR[custom.unit]));
    return Number(reminder);
  }, [reminder, custom]);

  if (id && !itemsLoading && !editing) return <Navigate to="/oggi" replace />;
  if (id && !loaded) return <PageLoader />;
  if (editing && !canEditItem(editing, getAgenda(editing.agendaId), user?.uid)) return <Navigate to={`/voce/${editing.id}`} replace />;

  const chosenAgendaId = editing ? editing.agendaId : agendas.some((a) => a.id === agendaChoice) ? agendaChoice : null;
  const chosenAgenda = getAgenda(chosenAgendaId);
  const isWork = isWorkSpace(chosenAgenda) && !!chosenAgendaId;
  const amTitolare = isTitolare(chosenAgenda, user?.uid);

  const chooseAgenda = (value: string) => {
    setAgendaChoice(value);
    const next = getAgenda(value);
    if (isWorkSpace(next) && form.category === 'personale') set('category', 'lavoro');
    if (next && !isWorkSpace(next) && (form.category === 'lavoro' || form.category === 'personale')) set('category', 'famiglia');
    if (user) setAssignees([user.uid]);
    setTeamVisible(false);
  };

  const toggleAssignee = (uid: string) => setAssignees((list) => (list.includes(uid) ? list.filter((x) => x !== uid) : [...list, uid]));

  const set = <K extends keyof ItemInput>(key: K, value: ItemInput[K]) => setForm((f) => ({ ...f, [key]: value }));

  const changeType = (type: ItemType) => {
    set('type', type);
    if (!editing) {
      const timed = type === 'evento';
      setHasTime(timed);
      set('time', timed ? (form.time ?? '09:00') : null);
    }
  };

  const changePriority = (p: ItemInput['priority']) => {
    set('priority', p);
    if (p === 'urgente' && reminder === 'none') setReminder('15');
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const errs: Record<string, string> = {};
    if (!form.title.trim()) errs.title = 'Inserisci un titolo.';
    if (!form.date) errs.date = 'Scegli una data.';
    if (hasTime && !form.time) errs.time = 'Scegli un orario o disattiva “Orario preciso”.';
    if (hasEnd) {
      const endDate = form.endDate ?? form.date;
      if (endDate < form.date) errs.end = 'La fine non può essere prima dell’inizio.';
      else if (endDate === form.date && hasTime && form.time && form.endTime && form.endTime <= form.time) errs.end = 'L’ora di fine deve essere dopo l’ora di inizio.';
    }
    if (reminder === 'custom' && (!custom.amount || custom.amount <= 0)) errs.reminder = 'Indica un anticipo valido.';
    if (form.recurrence !== 'none' && hasUntil && (!form.repeatUntil || form.repeatUntil < form.date)) errs.until = 'La ripetizione deve finire dopo la prima data.';
    if (isWork && amTitolare && !teamVisible && assignees.length === 0) errs.assignees = 'Scegli almeno una persona.';
    setErrors(errs);
    if (Object.keys(errs).length || !user) return;

    const input: ItemInput = {
      ...form,
      time: hasTime ? form.time : null,
      endDate: hasEnd ? (form.endDate ?? form.date) : null,
      endTime: hasEnd ? form.endTime : null,
      reminderMinutes,
      extraReminders: reminderMinutes === null ? [] : extra.slice(0, Math.max(0, maxReminders - 1)),
      repeatUntil: hasUntil ? form.repeatUntil : null,
    };
    const agendaId = chosenAgendaId;
    // Solo il titolare decide assegnatari e visibilità; il dipendente crea impegni solo per sé.
    const members = chosenAgenda?.members ?? [];
    const work: WorkFields | undefined = !isWork
      ? undefined
      : amTitolare
        ? { assignees: assignees.filter((a) => members.includes(a)).length ? assignees.filter((a) => members.includes(a)) : [user.uid], visibility: teamVisible ? 'team' : 'assegnati' }
        : { assignees: [user.uid], visibility: 'assegnati' };
    setSaving(true);
    try {
      if (editing && onlyDate) {
        const authorName = profile?.displayName || user.displayName || user.email || '';
        const keepWork: WorkFields | undefined = editing.assignees ? { assignees: editing.assignees, visibility: editing.visibility ?? 'assegnati' } : undefined;
        const newId = await detachOccurrence(user.uid, editing, onlyDate, input, editing.agendaId ? { id: editing.agendaId, authorName, work: amTitolare ? work : keepWork } : undefined);
        toast.success('Modificata solo questa volta');
        navigate(`/voce/${newId}`, { replace: true });
      } else if (editing) {
        await updateItem(user.uid, editing, input, amTitolare ? work : undefined);
        toast.success('Modifiche salvate');
        navigate(`/voce/${editing.id}`, { replace: true });
      } else {
        const authorName = profile?.displayName || user.displayName || user.email || '';
        const newId = await createItem(user.uid, input, timezone, agendaId ? { id: agendaId, authorName, work } : undefined);
        toast.success(agendaId ? `Aggiunto in ${agendaName(agendaId)}` : 'Impegno aggiunto', { label: 'Vedi', onClick: () => navigate(`/voce/${newId}`) });
        navigate(-1);
        // Conferma a chi crea l'impegno che l'avviso urgente è arrivato agli altri membri (e a chi no).
        if (agendaId) {
          waitForNewItemDelivery(agendaId, newId).then((r) => {
            if (!r || r.recipients === 0) return;
            const missing = [...r.noDeviceNames, ...r.failedNames];
            if (!missing.length) toast.success(r.recipients === 1 ? 'Avviso inviato all’altro membro' : `Avviso inviato a tutti i ${r.recipients} membri`);
            else toast.error(`Avviso inviato a ${r.delivered} membri su ${r.recipients}. Non raggiungibili: ${missing.join(', ')} (notifiche non attive).`);
          });
        }
      }
    } catch (err) {
      toast.error(errorMessage(err, 'Impossibile salvare. Riprova.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={submit} noValidate className="pb-28 md:pb-0">
      <PageHeader title={onlyDate ? 'Modifica solo questa volta' : editing ? 'Modifica' : 'Nuovo impegno'} back />
      <div className="space-y-5">
        {editing
          ? editing.agendaId && (
              <p className="flex items-center gap-2 text-sm font-medium text-brand">
                <SpaceIcon kind={spaceKind(chosenAgenda)} /> {isWork ? 'Lavoro' : 'Casa'}: {agendaName(editing.agendaId)}
              </p>
            )
          : agendas.length > 0 && (
              <ChipGroup
                label="Dove"
                value={chosenAgendaId ?? 'personal'}
                onChange={chooseAgenda}
                scroll
                options={[
                  { value: 'personal', label: 'Personale', icon: <SpaceIcon kind="personale" /> },
                  ...agendas.map((a) => ({ value: a.id, label: a.name, icon: <SpaceIcon kind={spaceKind(a)} /> })),
                ]}
              />
            )}

        {!editing && agendas.length > 0 && (
          <p className="-mt-3 flex items-start gap-1.5 text-xs text-slate-500">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            {isWork
              ? amTitolare
                ? 'Spazio Lavoro: lo vedono le persone a cui lo assegni e i titolari. Mai la famiglia.'
                : 'Spazio Lavoro: lo vedi tu e i titolari della tua azienda. La tua famiglia no.'
              : chosenAgendaId
                ? 'Spazio Casa: lo vedono solo i familiari. Il titolare non lo vede mai.'
                : 'Personale: lo vedi solo tu.'}
          </p>
        )}

        {isWork && amTitolare && chosenAgenda && (
          <div className="space-y-3 rounded-2xl border border-indigo-100 bg-indigo-50/50 p-4 dark:border-indigo-500/20 dark:bg-indigo-500/5">
            <label className="flex items-center justify-between gap-3 text-sm text-ink dark:text-slate-200">
              <span>
                <span className="block font-medium">Per tutto il team</span>
                <span className="text-slate-500">Riunioni, chiusure, scadenze comuni: lo vedono tutti i membri</span>
              </span>
              <Toggle checked={teamVisible} onChange={setTeamVisible} label="Per tutto il team" />
            </label>
            {!teamVisible && (
              <div className="space-y-1.5">
                <p className="text-sm font-medium text-slate-700 dark:text-slate-300">Assegna a</p>
                <div className="flex flex-wrap gap-2" role="group" aria-label="Assegna a">
                  {chosenAgenda.members.map((m) => {
                    const on = assignees.includes(m);
                    return (
                      <button
                        key={m}
                        type="button"
                        aria-pressed={on}
                        onClick={() => toggleAssignee(m)}
                        className={clsx(
                          'inline-flex h-10 items-center gap-1.5 rounded-full border px-4 text-sm font-medium transition',
                          on ? 'border-indigo-600 bg-indigo-600 text-white' : 'border-slate-200 bg-white text-slate-600 dark:border-night-border dark:bg-night-card dark:text-slate-300',
                        )}
                      >
                        {on && <Check className="h-4 w-4" />}
                        {m === user?.uid ? 'Io' : (chosenAgenda.memberNames[m] ?? 'Membro')}
                        <span className={clsx('text-xs', on ? 'text-indigo-100' : 'text-slate-400')}>{ROLE_LABELS[roleOf(chosenAgenda, m)]}</span>
                      </button>
                    );
                  })}
                </div>
                {errors.assignees && <p className="text-sm text-urgent">{errors.assignees}</p>}
              </div>
            )}
          </div>
        )}

        <ChipGroup label="Tipo" value={form.type} options={TYPE_OPTIONS} onChange={changeType} />

        <Input
          label="Titolo"
          autoFocus={!editing}
          value={form.title}
          onChange={(e) => set('title', e.target.value)}
          placeholder={form.type === 'promemoria' ? 'Es. Pagare fattura' : form.type === 'attivita' ? 'Es. Preparare preventivo' : 'Es. Riunione con il fornitore'}
          error={errors.title}
          maxLength={140}
          enterKeyHint="done"
        />

        <div className="grid grid-cols-2 gap-3">
          <Input
            label={form.type === 'evento' ? 'Data' : 'Scadenza'}
            type="date"
            value={form.date}
            onChange={(e) => {
              const date = e.target.value;
              setForm((f) => ({ ...f, date, endDate: f.endDate && date ? addDaysKey(date, Math.max(0, diffDaysKey(f.endDate, f.date))) : f.endDate }));
            }}
            error={errors.date}
          />
          {hasTime ? (
            <Input label="Ora" type="time" value={form.time ?? ''} onChange={(e) => set('time', e.target.value || null)} error={errors.time} />
          ) : (
            <div className="flex items-end">
              <Button
                type="button"
                variant="outline"
                size="md"
                block
                className="h-12"
                onClick={() => {
                  setHasTime(true);
                  set('time', form.time ?? '09:00');
                }}
              >
                + Aggiungi orario
              </Button>
            </div>
          )}
        </div>
        {hasTime && form.type !== 'evento' && (
          <button
            type="button"
            className="-mt-3 text-sm font-medium text-slate-500 hover:text-brand"
            onClick={() => {
              setHasTime(false);
              set('time', null);
            }}
          >
            Rimuovi orario (solo scadenza)
          </button>
        )}

        {hasEnd ? (
          <div className="-mt-1 space-y-1.5">
            <div className="grid grid-cols-2 gap-3">
              <Input label="Data fine" type="date" min={form.date} value={form.endDate ?? form.date} onChange={(e) => set('endDate', e.target.value || null)} error={errors.end} />
              <Input label="Ora fine" type="time" value={form.endTime ?? ''} onChange={(e) => set('endTime', e.target.value || null)} />
            </div>
            <button
              type="button"
              className="text-sm font-medium text-slate-500 hover:text-brand"
              onClick={() => {
                setHasEnd(false);
                setForm((f) => ({ ...f, endDate: null, endTime: null }));
              }}
            >
              Rimuovi fine
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="-mt-2 text-sm font-semibold text-brand"
            onClick={() => {
              setHasEnd(true);
              setForm((f) => ({ ...f, endDate: f.date, endTime: hasTime && f.time ? plusOneHour(f.time) : null }));
            }}
          >
            + Aggiungi data e ora di fine
          </button>
        )}

        <ChipGroup
          label="Priorità"
          value={form.priority}
          onChange={changePriority}
          options={PRIORITIES.map((p) => ({ value: p, label: PRIORITY_LABELS[p], activeClass: PRIORITY_STYLES[p].chip }))}
        />

        <div className="space-y-1.5">
          <Select label="Promemoria" value={reminder} onChange={(e) => setReminder(e.target.value as ReminderChoice)} error={errors.reminder}>
            <option value="none">Nessun promemoria</option>
            {REMINDER_PRESETS.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
            <option value="custom">Personalizzato…</option>
          </Select>
          {reminder === 'custom' && (
            <div className="grid grid-cols-2 gap-3">
              <Input type="number" min={1} inputMode="numeric" aria-label="Anticipo" value={custom.amount || ''} onChange={(e) => setCustom((c) => ({ ...c, amount: Number(e.target.value) }))} />
              <Select aria-label="Unità" value={custom.unit} onChange={(e) => setCustom((c) => ({ ...c, unit: e.target.value as CustomUnit }))}>
                <option value="minuti">minuti prima</option>
                <option value="ore">ore prima</option>
                <option value="giorni">giorni prima</option>
              </Select>
            </div>
          )}
          {reminderMinutes !== null && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {extra.map((m) => (
                <span key={m} className="inline-flex h-9 items-center gap-1 rounded-full bg-brand-light pl-3 pr-1 text-sm font-medium text-brand dark:bg-blue-500/15 dark:text-blue-300">
                  {reminderLabel(m)}
                  <button type="button" aria-label={`Togli ${reminderLabel(m)}`} onClick={() => setExtra((l) => l.filter((x) => x !== m))} className="rounded-full p-1 hover:bg-white/60 dark:hover:bg-white/10">
                    <X className="h-3.5 w-3.5" />
                  </button>
                </span>
              ))}
              {extra.length < maxReminders - 1 ? (
                <label className="relative inline-flex h-9 cursor-pointer items-center gap-1 rounded-full border border-dashed border-slate-300 px-3 text-sm font-medium text-slate-600 hover:border-brand hover:text-brand dark:border-night-border dark:text-slate-300">
                  <Plus className="h-4 w-4" /> Altro promemoria
                  <select
                    aria-label="Aggiungi un altro promemoria"
                    className="absolute inset-0 cursor-pointer opacity-0"
                    value=""
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (v && v !== reminderMinutes) setExtra((l) => [...new Set([...l, v])]);
                    }}
                  >
                    <option value="">Scegli…</option>
                    {REMINDER_PRESETS.filter((p) => p.value !== reminderMinutes && !extra.includes(p.value)).map((p) => (
                      <option key={p.value} value={p.value}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                limitsActive && maxReminders === 1 && <span className="text-xs text-slate-500">Più promemoria per impegno con il piano Famiglia o Lavoro.</span>
              )}
            </div>
          )}
          {!hasTime && reminderMinutes !== null && <p className="text-xs text-slate-500">Senza orario, il promemoria è calcolato rispetto alle 09:00 del giorno di scadenza.</p>}
        </div>

        {!onlyDate && (
          <div className="space-y-3">
            <Select label="Ripetizione" value={form.recurrence} onChange={(e) => set('recurrence', e.target.value as ItemInput['recurrence'])}>
              {RECURRENCES.map((r) => (
                <option key={r} value={r}>
                  {RECURRENCE_LABELS[r]}
                </option>
              ))}
            </Select>
            {form.recurrence !== 'none' && (
              <div className="space-y-3 rounded-2xl border border-slate-100 bg-white p-4 dark:border-night-border dark:bg-night-card">
                <div className="flex items-center gap-2 text-sm text-ink dark:text-slate-200">
                  <span>Ogni</span>
                  <input
                    type="number"
                    min={1}
                    max={99}
                    inputMode="numeric"
                    aria-label="Ogni quanti"
                    value={form.repeatEvery ?? 1}
                    onChange={(e) => set('repeatEvery', Math.max(1, Math.min(99, Number(e.target.value) || 1)))}
                    className="h-10 w-16 rounded-xl border border-slate-200 bg-white px-2 text-center text-base dark:border-night-border dark:bg-night"
                  />
                  <span>{RECURRENCE_UNITS[form.recurrence][(form.repeatEvery ?? 1) === 1 ? 0 : 1]}</span>
                </div>
                {form.recurrence === 'weekly' && (
                  <div className="flex flex-wrap gap-1.5" role="group" aria-label="Giorni della settimana">
                    {WEEKDAYS_SHORT.map((label, i) => {
                      const day = i + 1;
                      const chosen = form.repeatDays?.length ? form.repeatDays : [weekday(form.date)];
                      const on = chosen.includes(day);
                      return (
                        <button
                          key={day}
                          type="button"
                          aria-pressed={on}
                          onClick={() => {
                            const next = on ? chosen.filter((d) => d !== day) : [...chosen, day];
                            set('repeatDays', next.length ? next.sort() : chosen);
                          }}
                          className={clsx('h-10 w-11 rounded-xl text-sm font-semibold transition', on ? 'bg-brand text-white' : 'bg-slate-100 text-slate-600 dark:bg-white/5 dark:text-slate-300')}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                )}
                <label className="flex items-center justify-between gap-3 text-sm text-ink dark:text-slate-200">
                  <span>Finisce in una data</span>
                  <Toggle
                    checked={hasUntil}
                    onChange={(v) => {
                      setHasUntil(v);
                      if (v && !form.repeatUntil) set('repeatUntil', addDaysKey(form.date, 90));
                    }}
                    label="Finisce in una data"
                  />
                </label>
                {hasUntil && <Input type="date" label="Ultima volta" value={form.repeatUntil ?? ''} min={form.date} onChange={(e) => set('repeatUntil', e.target.value || null)} error={errors.until} />}
                <p className="text-xs text-slate-500">{describeRule({ ...form, repeatUntil: hasUntil ? form.repeatUntil : null }, form.date)}</p>
              </div>
            )}
          </div>
        )}

        <button type="button" onClick={() => setShowMore((s) => !s)} className="flex items-center gap-1 text-sm font-semibold text-brand" aria-expanded={showMore}>
          <ChevronDown className={clsx('h-4 w-4 transition', showMore && 'rotate-180')} /> {showMore ? 'Meno opzioni' : 'Altre opzioni'}
        </button>

        {showMore && (
          <div className="animate-fade-in space-y-5">
            <ChipGroup
              label="Categoria"
              value={form.category}
              onChange={(c) => set('category', c)}
              options={CATEGORIES.map((c) => ({ value: c, label: CATEGORY_LABELS[c], icon: <CategoryIcon category={c} /> }))}
            />
            {!chosenAgendaId && hasWork && form.category === 'lavoro' && (
              <p className="-mt-3 text-xs text-slate-500">
                Questo impegno resta privato. Per farlo vedere al titolare salvalo nello spazio Lavoro della tua azienda.
              </p>
            )}
            <Textarea label="Descrizione (facoltativa)" value={form.description} onChange={(e) => set('description', e.target.value)} placeholder="Note, indirizzo, dettagli…" maxLength={2000} />
            <div className="grid grid-cols-2 gap-3">
              <Select label="Stato" value={form.status} onChange={(e) => set('status', e.target.value as ItemInput['status'])}>
                {STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {STATUS_LABELS[s]}
                  </option>
                ))}
              </Select>
            </div>
          </div>
        )}
      </div>

      <div className="fixed inset-x-0 bottom-0 z-40 border-t border-slate-100 bg-white/95 p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] backdrop-blur dark:border-night-border dark:bg-night-card/95 md:static md:mt-8 md:border-0 md:bg-transparent md:p-0">
        <div className="mx-auto flex max-w-3xl gap-3">
          <Button type="button" variant="ghost" size="lg" onClick={() => navigate(-1)}>
            Annulla
          </Button>
          <Button type="submit" size="lg" block loading={saving}>
            {editing ? 'Salva modifiche' : 'Aggiungi'}
          </Button>
        </div>
      </div>
    </form>
  );
}
