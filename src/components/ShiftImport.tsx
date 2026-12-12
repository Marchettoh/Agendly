import { useMemo, useRef, useState } from 'react';
import { CalendarClock, Plus } from 'lucide-react';
import { Button } from './ui/Button';
import { Input, Select } from './ui/Field';
import { ChipGroup } from './ui/Chips';
import { Sheet } from './ui/Sheet';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import { useToast } from '../contexts/ToastContext';
import { importEvents } from '../lib/calendars';
import { gridFromOcr, parseGrid, shiftPlace, shiftToInput, type Cell, type FoundShift } from '../lib/turni';
import { isWorkSpace } from '../lib/spaces';
import { capitalize, formatDateKey, todayKey } from '../lib/time';
import { errorMessage } from '../lib/errors';

/** Preferenze dell'import turni, ricordate su questo dispositivo. */
interface Prefs {
  name: string;
  places: string[];
  place: string;
  target: string;
  reminder: string;
}

const PREFS_KEY = 'agendly:turni';
const DEFAULT_PLACES = ['Gastronomia', 'Rhio'];

function loadPrefs(fallbackName: string): Prefs {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS_KEY) ?? 'null') as Partial<Prefs> | null;
    const places = p?.places?.length ? p.places : DEFAULT_PLACES;
    return { name: p?.name || fallbackName, places, place: p?.place && places.includes(p.place) ? p.place : places[0], target: p?.target ?? '', reminder: p?.reminder ?? '' };
  } catch {
    return { name: fallbackName, places: DEFAULT_PLACES, place: DEFAULT_PLACES[0], target: '', reminder: '' };
  }
}

function savePrefs(p: Prefs) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(p));
  } catch {
    /* spazio pieno o navigazione privata: pazienza */
  }
}

interface Sheetgrid {
  label: string;
  rows: Cell[][];
}

const isExcel = (f: File) => /\.(xlsx|xlsm)$/i.test(f.name) || f.type.includes('spreadsheetml');

/**
 * Impostazioni › Calendari › "Importa turni": carica uno o più fogli orari (Excel o screenshot),
 * trova le celle col tuo nome e crea i turni in agenda, con il luogo di lavoro scelto.
 */
export function ShiftImport() {
  const { user } = useAuth();
  const { profile, items, agendas, timezone } = useData();
  const toast = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const firstName = (profile?.displayName || user?.displayName || '').trim().split(/\s+/)[0] ?? '';
  const [prefs, setPrefs] = useState<Prefs>(() => loadPrefs(firstName));
  const [grids, setGrids] = useState<Sheetgrid[] | null>(null);
  const [reading, setReading] = useState<string | null>(null);
  const [failed, setFailed] = useState<string[]>([]);
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [newPlace, setNewPlace] = useState('');
  const [progress, setProgress] = useState<number | null>(null);

  const update = (patch: Partial<Prefs>) => {
    setPrefs((p) => {
      const next = { ...p, ...patch };
      savePrefs(next);
      return next;
    });
  };

  const today = todayKey(timezone);
  const parsed = useMemo(() => {
    if (!grids) return null;
    const all = grids.map((g) => ({ label: g.label, ...parseGrid(g.rows, prefs.name, prefs.places, today) }));
    const byId = new Map(all.flatMap((g) => g.shifts).map((s) => [s.id, s]));
    return { shifts: [...byId.values()].sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start)), days: all.flatMap((g) => g.days).sort(), noDays: all.filter((g) => !g.days.length).map((g) => g.label) };
  }, [grids, prefs.name, prefs.places, today]);

  if (!user) return null;

  const placeOf = (s: FoundShift) => overrides[s.id] ?? shiftPlace(s, prefs.place);

  const onFiles = async (list: FileList | null) => {
    const files = [...(list ?? [])].slice(0, 12);
    if (fileRef.current) fileRef.current.value = '';
    if (!files.length) return;
    const out: Sheetgrid[] = [];
    const bad: string[] = [];
    let ocr: Awaited<ReturnType<typeof import('../lib/ocr').openOcr>> | null = null;
    try {
      for (const [k, f] of files.entries()) {
        if (f.size > 15 * 1024 * 1024) {
          bad.push(`${f.name} (troppo grande)`);
          continue;
        }
        setReading(files.length > 1 ? `Leggo ${k + 1} di ${files.length}…` : 'Leggo il foglio…');
        try {
          if (isExcel(f)) {
            const { default: readExcelFile } = await import('read-excel-file/browser');
            for (const s of await readExcelFile(f)) out.push({ label: `${f.name} · ${s.sheet}`, rows: s.data as Cell[][] });
          } else if (f.type.startsWith('image/')) {
            if (!ocr) {
              setReading('Preparo la lettura delle immagini (solo la prima volta ci vuole un po’)…');
              const { openOcr } = await import('../lib/ocr');
              ocr = await openOcr();
              setReading(files.length > 1 ? `Leggo ${k + 1} di ${files.length}…` : 'Leggo il foglio…');
            }
            out.push({ label: f.name, rows: gridFromOcr(await ocr.read(f)) });
          } else bad.push(`${f.name} (formato non supportato)`);
        } catch (e) {
          console.warn('Import turni', f.name, e);
          bad.push(f.name);
        }
      }
    } finally {
      await ocr?.close().catch(() => undefined);
      setReading(null);
    }
    if (!out.length) {
      toast.error(bad.length ? `Non riesco a leggere ${bad.join(', ')}.` : 'Nessun foglio da leggere.');
      return;
    }
    setFailed(bad);
    setOverrides({});
    setExcluded(new Set());
    setGrids(out);
  };

  const chosen = parsed?.shifts.filter((s) => !excluded.has(s.id)) ?? [];

  const doImport = async () => {
    if (!chosen.length) return;
    const agenda = agendas.find((a) => a.id === prefs.target);
    const reminder = prefs.reminder ? Number(prefs.reminder) : null;
    setProgress(0);
    try {
      const r = await importEvents(
        user.uid,
        chosen.map((s) => {
          const place = placeOf(s);
          // Il luogo entra nella chiave: se cambi luogo e reimporti, il turno nuovo non viene scambiato per un doppione
          return { sourceUid: `${s.id}:${place.toLowerCase()}`, input: shiftToInput(s, place, reminder), anchorDate: s.date, skipDates: [] };
        }),
        timezone,
        items,
        {
          agendaId: agenda?.id ?? null,
          authorName: profile?.displayName || user.displayName || '',
          work: agenda && isWorkSpace(agenda) ? { assignees: [user.uid], visibility: 'assegnati' } : undefined,
        },
        setProgress,
      );
      toast.success(r.created ? `Aggiunti ${r.created} turni${r.duplicates ? ` (${r.duplicates} c’erano già)` : ''}` : 'Questi turni erano già in agenda');
      setGrids(null);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setProgress(null);
    }
  };

  const addPlace = () => {
    const p = newPlace.trim().slice(0, 40);
    if (!p) return;
    if (!prefs.places.some((x) => x.toLowerCase() === p.toLowerCase())) update({ places: [...prefs.places, p], place: p });
    setNewPlace('');
  };

  const range = parsed?.days.length ? `${formatDateKey(parsed.days[0], 'd MMM')} – ${formatDateKey(parsed.days[parsed.days.length - 1], 'd MMM yyyy')}` : '';

  return (
    <>
      <div className="border-t border-slate-100 pt-4 dark:border-night-border">
        <p className="font-medium text-ink dark:text-slate-100">Importa i turni dal foglio orari</p>
        <p className="mb-3 text-sm text-slate-500">
          Carica il foglio orari della settimana (file Excel o screenshot, anche più di uno insieme): Agendly trova le celle col tuo nome e mette i turni in agenda.
        </p>
        <input ref={fileRef} type="file" multiple accept="image/*,.xlsx,.xlsm" className="hidden" onChange={(e) => onFiles(e.target.files)} />
        <Button variant="outline" icon={<CalendarClock className="h-5 w-5" />} loading={!!reading} onClick={() => fileRef.current?.click()}>
          {reading ?? 'Carica foglio orari'}
        </Button>
      </div>

      <Sheet open={!!grids} onClose={() => progress === null && setGrids(null)} title="Importa turni">
        {parsed && (
          <div className="space-y-4">
            <Input label="Il tuo nome nel foglio" value={prefs.name} onChange={(e) => update({ name: e.target.value })} placeholder="Es. MARCO" autoCapitalize="characters" />
            <div className="space-y-2">
              <ChipGroup label="Luogo di lavoro" value={prefs.place} options={prefs.places.map((p) => ({ value: p, label: p }))} onChange={(place) => update({ place })} />
              <div className="flex gap-2">
                <div className="flex-1">
                  <Input value={newPlace} onChange={(e) => setNewPlace(e.target.value)} placeholder="Altro luogo…" aria-label="Aggiungi un luogo" onKeyDown={(e) => e.key === 'Enter' && addPlace()} />
                </div>
                <Button variant="ghost" icon={<Plus className="h-4 w-4" />} onClick={addPlace} disabled={!newPlace.trim()}>
                  Aggiungi
                </Button>
              </div>
              <p className="text-xs text-slate-500">Se nella cella c’è scritto il luogo (es. “RHIO” o “GASTR”) vale quello; “DA RHIO” diventa “Gastronomia + Rhio”.</p>
            </div>

            {parsed.shifts.length ? (
              <div className="space-y-1">
                <p className="text-sm text-slate-600 dark:text-slate-300">
                  <strong>{parsed.shifts.length}</strong> turni di {prefs.name.toUpperCase()} {range && `dal ${range}`}. Togli la spunta a quelli da non importare.
                </p>
                <ul className="max-h-[38vh] divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200 dark:divide-night-border dark:border-night-border">
                  {parsed.shifts.map((s) => {
                    const on = !excluded.has(s.id);
                    return (
                      <li key={s.id} className="flex items-center gap-3 px-3 py-2">
                        <input
                          type="checkbox"
                          className="h-5 w-5 accent-brand"
                          checked={on}
                          aria-label={`Importa il turno del ${s.date} ${s.start}`}
                          onChange={() =>
                            setExcluded((x) => {
                              const n = new Set(x);
                              if (on) n.add(s.id);
                              else n.delete(s.id);
                              return n;
                            })
                          }
                        />
                        <div className="min-w-0 flex-1">
                          <p className="text-[15px] font-medium text-ink dark:text-slate-100">{capitalize(formatDateKey(s.date, 'EEE d MMM'))}</p>
                          <p className="text-sm text-slate-500">
                            {s.start}–{s.end}
                          </p>
                        </div>
                        <select
                          className="h-9 rounded-lg border border-slate-200 bg-white px-2 text-sm dark:border-night-border dark:bg-night dark:text-slate-100"
                          value={placeOf(s)}
                          aria-label="Luogo"
                          onChange={(e) => setOverrides((o) => ({ ...o, [s.id]: e.target.value }))}
                        >
                          {[...new Set([...prefs.places, placeOf(s)])].map((p) => (
                            <option key={p} value={p}>
                              {p}
                            </option>
                          ))}
                        </select>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : (
              <p className="rounded-xl bg-slate-50 p-3 text-sm text-slate-600 dark:bg-night dark:text-slate-300">
                {parsed.days.length
                  ? `Nel foglio (${range}) non trovo turni con il nome “${prefs.name}”. Controlla come è scritto.`
                  : 'Non trovo i giorni della settimana nel foglio (es. “LUN 14”). Prova con uno screenshot più nitido o con il file Excel.'}
              </p>
            )}
            {(failed.length > 0 || parsed.noDays.length > 0) && (
              <p className="text-xs text-amber-700 dark:text-amber-400">Non letti: {[...failed, ...parsed.noDays].join(', ')}.</p>
            )}

            <div className="grid gap-3 sm:grid-cols-2">
              <Select label="Metti in" value={prefs.target} onChange={(e) => update({ target: e.target.value })}>
                <option value="">Personale (solo tu)</option>
                {agendas
                  .filter((a) => !a.pending)
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({isWorkSpace(a) ? 'Lavoro, assegnati a te' : 'Casa'})
                    </option>
                  ))}
              </Select>
              <Select label="Promemoria" value={prefs.reminder} onChange={(e) => update({ reminder: e.target.value })}>
                <option value="">Nessuno</option>
                <option value="30">30 minuti prima</option>
                <option value="60">1 ora prima</option>
                <option value="120">2 ore prima</option>
              </Select>
            </div>
            <p className="text-sm text-slate-500">Controlla i turni prima di confermare: la lettura delle immagini può sbagliare. I turni già importati non vengono duplicati.</p>
            <Button block size="lg" loading={progress !== null} disabled={!chosen.length} onClick={doImport}>
              {progress !== null ? `Aggiungo… ${progress}/${chosen.length}` : `Aggiungi ${chosen.length} turni`}
            </Button>
          </div>
        )}
      </Sheet>
    </>
  );
}
