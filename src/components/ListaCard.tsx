import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Check, ListChecks, Plus, ShoppingCart, Trash2, X } from 'lucide-react';
import clsx from 'clsx';
import { Card } from './ui/Card';
import { Segmented } from './ui/Chips';
import { SpaceIcon } from './Spaces';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import { useToast } from '../contexts/ToastContext';
import { errorMessage } from '../lib/errors';
import { isWorkSpace } from '../lib/spaces';
import { formatDateKey, todayKey } from '../lib/time';
import {
  LIST_TEXT_MAX,
  addListEntry,
  deleteListEntries,
  deleteListEntry,
  setListEntryDone,
  shoppingView,
  staleEntries,
  subscribeLista,
  todayView,
  type ListEntry,
  type ListKind,
} from '../lib/lista';

const TAB_KEY = 'agendly-lista-tab';
const WHERE_KEY = 'agendly-lista-dove';

function readLocal(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writeLocal(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* archiviazione non disponibile */
  }
}

/** "Da fare oggi" e "Spesa": lista veloce da spuntare, personale o condivisa con la famiglia. */
export function ListaCard() {
  const { user } = useAuth();
  const { agendas, agendasReady, profile, timezone, defaultAgendaId } = useData();
  const toast = useToast();
  const uid = user?.uid ?? '';
  const authorName = profile?.displayName || user?.displayName || user?.email || '';
  const today = todayKey(timezone);

  const casaSpaces = useMemo(() => agendas.filter((a) => !isWorkSpace(a) && !a.pending), [agendas]);
  const [tab, setTabState] = useState<ListKind>(() => (readLocal(TAB_KEY) === 'spesa' ? 'spesa' : 'oggi'));
  const [whereRaw, setWhereRaw] = useState<string | null>(() => readLocal(WHERE_KEY));
  // Dove: "personale" oppure l'id di un'agenda di Casa. Senza scelta salvata si parte dalla
  // famiglia predefinita (o dalla prima), così la spesa è subito condivisa.
  const where = useMemo(() => {
    if (whereRaw === 'personale') return 'personale';
    if (whereRaw && casaSpaces.some((a) => a.id === whereRaw)) return whereRaw;
    if (defaultAgendaId && casaSpaces.some((a) => a.id === defaultAgendaId)) return defaultAgendaId;
    return casaSpaces[0]?.id ?? 'personale';
  }, [whereRaw, casaSpaces, defaultAgendaId]);
  const agendaId = where === 'personale' ? null : where;

  const [entries, setEntries] = useState<ListEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [text, setText] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const cleaned = useRef(new Set<string>());

  useEffect(() => {
    // Finché le agende non sono arrivate non si sa ancora se la lista è personale o di famiglia.
    if (!uid || !agendasReady) return;
    setLoading(true);
    setEntries([]);
    return subscribeLista(
      uid,
      agendaId,
      (list) => {
        setEntries(list);
        setLoading(false);
      },
      (e) => {
        setLoading(false);
        console.error('Lista non disponibile', e);
      },
    );
  }, [uid, agendaId, agendasReady]);

  // Pulizia silenziosa delle voci "da fare" spuntate da più di una settimana.
  useEffect(() => {
    const key = `${agendaId ?? 'personale'}:${today}`;
    if (loading || !uid || cleaned.current.has(key)) return;
    const stale = staleEntries(entries, today);
    cleaned.current.add(key);
    if (stale.length) deleteListEntries(uid, agendaId, stale).catch((e) => console.error('Pulizia lista non riuscita', e));
  }, [entries, loading, uid, agendaId, today]);

  const view = useMemo(() => (tab === 'oggi' ? todayView(entries, today) : shoppingView(entries)), [entries, tab, today]);
  const shared = agendaId !== null;

  const setTab = (t: ListKind) => {
    setTabState(t);
    writeLocal(TAB_KEY, t);
  };
  const setWhere = (w: string) => {
    setWhereRaw(w);
    writeLocal(WHERE_KEY, w);
  };

  const add = async (e: FormEvent) => {
    e.preventDefault();
    const value = text.trim();
    if (!value || !uid || loading) return;
    setText('');
    inputRef.current?.focus();
    try {
      await addListEntry(uid, agendaId, tab, value, today, authorName);
    } catch (err) {
      setText(value);
      toast.error(errorMessage(err));
    }
  };

  const toggle = async (entry: ListEntry) => {
    try {
      await setListEntryDone(uid, agendaId, entry, !entry.done, today, authorName);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const remove = async (entry: ListEntry) => {
    try {
      await deleteListEntry(uid, agendaId, entry.id);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const clearDone = async () => {
    try {
      await deleteListEntries(uid, agendaId, view.done.map((x) => x.id));
      toast.show('Spuntati tolti dalla lista');
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const total = view.open.length + view.done.length;
  const placeholder = tab === 'oggi' ? 'Aggiungi una cosa da fare…' : 'Aggiungi alla spesa…';

  const renderEntry = (entry: ListEntry) => {
    const carried = tab === 'oggi' && !entry.done && entry.date && entry.date < today;
    const meta = [
      carried ? `dal ${formatDateKey(entry.date!, 'd MMM')}` : null,
      shared && entry.done && entry.doneByName ? `fatto da ${entry.doneBy === uid ? 'te' : entry.doneByName}` : null,
      shared && !entry.done && entry.createdBy !== uid && entry.createdByName ? `aggiunto da ${entry.createdByName}` : null,
    ].filter(Boolean);
    return (
      <li key={entry.id} className="group flex items-center gap-3 py-1.5">
        <button
          type="button"
          role="checkbox"
          aria-checked={entry.done}
          aria-label={entry.done ? `Togli la spunta a ${entry.text}` : `Spunta ${entry.text}`}
          onClick={() => toggle(entry)}
          className={clsx(
            'flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border-2 transition active:scale-90',
            entry.done ? 'border-success bg-success text-white' : 'border-slate-300 bg-white hover:border-brand dark:border-slate-600 dark:bg-night',
          )}
        >
          {entry.done && <Check className="h-4 w-4" strokeWidth={3} />}
        </button>
        <div className="min-w-0 flex-1">
          <p className={clsx('break-words text-[15px]', entry.done ? 'text-slate-400 line-through dark:text-slate-500' : 'text-ink dark:text-slate-100')}>{entry.text}</p>
          {meta.length > 0 && <p className={clsx('text-xs', carried ? 'text-warning' : 'text-slate-400 dark:text-slate-500')}>{meta.join(' · ')}</p>}
        </div>
        <button
          type="button"
          aria-label={`Elimina ${entry.text}`}
          onClick={() => remove(entry)}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-300 transition hover:bg-slate-100 hover:text-urgent dark:text-slate-600 dark:hover:bg-white/5 md:opacity-0 md:group-hover:opacity-100 md:focus:opacity-100"
        >
          <X className="h-4 w-4" />
        </button>
      </li>
    );
  };

  return (
    <Card className="mb-6 p-4">
      <div className="mb-3 flex items-center gap-2">
        {tab === 'oggi' ? <ListChecks className="h-5 w-5 text-brand" /> : <ShoppingCart className="h-5 w-5 text-brand" />}
        <h2 className="flex-1 text-base font-semibold text-ink dark:text-slate-100">La mia lista</h2>
        {total > 0 && (
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-600 dark:bg-white/10 dark:text-slate-300">
            {view.done.length}/{total}
          </span>
        )}
      </div>

      <Segmented<ListKind>
        ariaLabel="Lista"
        value={tab}
        onChange={setTab}
        options={[
          { value: 'oggi', label: 'Da fare oggi' },
          { value: 'spesa', label: 'Spesa' },
        ]}
      />

      {casaSpaces.length > 0 && (
        <div className="no-scrollbar -mx-4 mt-3 flex gap-2 overflow-x-auto px-4" role="radiogroup" aria-label="Di chi è la lista">
          {[{ id: 'personale', name: 'Solo io' }, ...casaSpaces].map((s) => {
            const active = s.id === where;
            return (
              <button
                key={s.id}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => setWhere(s.id)}
                className={clsx(
                  'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition',
                  active
                    ? 'border-emerald-600 bg-emerald-600 text-white dark:border-emerald-500 dark:bg-emerald-500/80'
                    : 'border-slate-200 bg-white text-slate-600 dark:border-night-border dark:bg-night-card dark:text-slate-300',
                )}
              >
                <SpaceIcon kind={s.id === 'personale' ? 'personale' : 'casa'} className="h-3.5 w-3.5" />
                {s.name}
              </button>
            );
          })}
        </div>
      )}

      <form onSubmit={add} className="mt-3 flex gap-2">
        <input
          ref={inputRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={LIST_TEXT_MAX}
          placeholder={placeholder}
          aria-label={placeholder}
          enterKeyHint="done"
          className="h-11 min-w-0 flex-1 rounded-xl border border-slate-200 bg-white px-4 text-base text-ink placeholder:text-slate-400 focus:border-brand focus:outline-none focus:ring-4 focus:ring-brand/15 dark:border-night-border dark:bg-night dark:text-slate-100 dark:placeholder:text-slate-500 md:text-[15px]"
        />
        <button
          type="submit"
          disabled={!text.trim() || loading}
          aria-label="Aggiungi"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand text-white transition hover:bg-blue-700 disabled:opacity-40"
        >
          <Plus className="h-5 w-5" strokeWidth={2.5} />
        </button>
      </form>

      {!loading && total === 0 && (
        <p className="mt-3 text-sm text-slate-500 dark:text-slate-400">
          {tab === 'oggi' ? 'Niente in lista per oggi.' : 'La lista della spesa è vuota.'}
          {shared && ' La vede tutta la famiglia, senza notifiche.'}
        </p>
      )}

      {total > 0 && (
        <ul className="mt-2 divide-y divide-slate-50 dark:divide-white/5">
          {view.open.map(renderEntry)}
          {view.done.map(renderEntry)}
        </ul>
      )}

      {tab === 'spesa' && view.done.length > 0 && (
        <button type="button" onClick={clearDone} className="mt-2 inline-flex items-center gap-1.5 text-sm font-semibold text-slate-500 hover:text-urgent dark:text-slate-400">
          <Trash2 className="h-4 w-4" /> Togli spuntati ({view.done.length})
        </button>
      )}
    </Card>
  );
}
