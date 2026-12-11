import { useEffect, useRef, useState } from 'react';
import { CalendarSync, Copy, FileUp, Link2Off, RefreshCw } from 'lucide-react';
import { Card } from './ui/Card';
import { Button } from './ui/Button';
import { Select } from './ui/Field';
import { Sheet } from './ui/Sheet';
import { ShiftImport } from './ShiftImport';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import { useToast } from '../contexts/ToastContext';
import { feedUrl, googleSubscribeUrl, importEvents, rotateFeed, subscribeFeedToken, webcalUrl } from '../lib/calendars';
import { parseIcs, type ImportResult } from '../lib/icsImport';
import { isWorkSpace } from '../lib/spaces';
import { addDaysKey, todayKey } from '../lib/time';
import { errorMessage } from '../lib/errors';

/** Impostazioni › Calendari: feed iCal da aggiungere a Google/Apple/Outlook e importazione di file .ics. */
export function CalendarsSection() {
  const { user } = useAuth();
  const { profile, items, agendas, timezone } = useData();
  const toast = useToast();
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [parsed, setParsed] = useState<(ImportResult & { fileName: string }) | null>(null);
  const [target, setTarget] = useState('');
  const [progress, setProgress] = useState<number | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => (user ? subscribeFeedToken(user.uid, setToken) : undefined), [user]);
  if (!user) return null;

  const rotate = async (enable: boolean, msg: string) => {
    setBusy(true);
    try {
      const t = await rotateFeed(enable);
      setToken(t);
      toast.success(msg);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    if (!token) return;
    try {
      await navigator.clipboard.writeText(feedUrl(token));
      toast.success('Link copiato');
    } catch {
      toast.error('Copia non riuscita: tieni premuto sul link per copiarlo.');
    }
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      toast.error('Il file è troppo grande (massimo 5 MB).');
      return;
    }
    const today = todayKey(timezone);
    const result = parseIcs(await file.text(), timezone, today, addDaysKey(today, -365));
    if (!result.events.length) toast.error('Nessun evento da importare in questo file.');
    else setParsed({ ...result, fileName: file.name });
    if (fileRef.current) fileRef.current.value = '';
  };

  const doImport = async () => {
    if (!parsed) return;
    const agenda = agendas.find((a) => a.id === target);
    setProgress(0);
    try {
      const r = await importEvents(
        user.uid,
        parsed.events,
        timezone,
        items,
        {
          agendaId: agenda?.id ?? null,
          authorName: profile?.displayName || user.displayName || '',
          work: agenda && isWorkSpace(agenda) ? { assignees: [user.uid], visibility: 'assegnati' } : undefined,
        },
        setProgress,
      );
      toast.success(
        r.created ? `Importati ${r.created} impegni${r.duplicates ? ` (${r.duplicates} già presenti)` : ''}` : 'Erano già tutti importati',
      );
      setParsed(null);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setProgress(null);
    }
  };

  const recurring = parsed?.events.filter((e) => e.input.recurrence !== 'none').length ?? 0;

  return (
    <>
      <Card className="space-y-4 p-5">
        <div>
          <p className="font-medium text-ink dark:text-slate-100">Vedi Agendly nel tuo calendario</p>
          <p className="text-sm text-slate-500">
            Google Calendar, Apple Calendario e Outlook mostrano i tuoi impegni (personali, Casa e Lavoro) e si aggiornano da soli ogni qualche ora. Il link è segreto: non condividerlo.
          </p>
        </div>
        {token === undefined ? null : token ? (
          <div className="space-y-2">
            <div className="grid gap-2 sm:grid-cols-2">
              <a href={googleSubscribeUrl(token)} target="_blank" rel="noreferrer">
                <Button block variant="secondary">Aggiungi a Google Calendar</Button>
              </a>
              <a href={webcalUrl(token)}>
                <Button block variant="secondary">Apple Calendario / Outlook</Button>
              </a>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="ghost" icon={<Copy className="h-4 w-4" />} onClick={copy}>
                Copia link
              </Button>
              <Button size="sm" variant="ghost" icon={<RefreshCw className="h-4 w-4" />} loading={busy} onClick={() => rotate(true, 'Nuovo link creato: il vecchio non funziona più')}>
                Nuovo link
              </Button>
              <Button size="sm" variant="ghost" icon={<Link2Off className="h-4 w-4" />} disabled={busy} onClick={() => rotate(false, 'Link disattivato')}>
                Disattiva
              </Button>
            </div>
          </div>
        ) : (
          <Button icon={<CalendarSync className="h-5 w-5" />} loading={busy} onClick={() => rotate(true, 'Link del calendario pronto')}>
            Collega il calendario
          </Button>
        )}
        <div className="border-t border-slate-100 pt-4 dark:border-night-border">
          <p className="font-medium text-ink dark:text-slate-100">Importa da un altro calendario</p>
          <p className="mb-3 text-sm text-slate-500">Carica un file .ics esportato da Google Calendar, Apple Calendario o Outlook. Gli eventi già importati non vengono duplicati.</p>
          <input ref={fileRef} type="file" accept=".ics,text/calendar" className="hidden" onChange={(e) => onFile(e.target.files?.[0])} />
          <Button variant="outline" icon={<FileUp className="h-5 w-5" />} onClick={() => fileRef.current?.click()}>
            Scegli file .ics
          </Button>
        </div>
        <ShiftImport />
      </Card>

      <Sheet open={!!parsed} onClose={() => progress === null && setParsed(null)} title="Importa calendario">
        {parsed && (
          <div className="space-y-4">
            <p className="text-[15px] text-ink dark:text-slate-200">
              In <strong>{parsed.fileName}</strong> ci sono <strong>{parsed.events.length}</strong> eventi da importare
              {recurring ? `, di cui ${recurring} ${recurring === 1 ? 'ricorrente' : 'ricorrenti'}` : ''}.
              {parsed.skipped ? ` ${parsed.skipped} saltati (annullati o più vecchi di un anno).` : ''}
              {parsed.simplified ? ` ${parsed.simplified} con ripetizioni non supportate verranno importati come impegno singolo.` : ''}
            </p>
            <Select label="Importa in" value={target} onChange={(e) => setTarget(e.target.value)}>
              <option value="">Personale (solo tu)</option>
              {agendas
                .filter((a) => !a.pending)
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} ({isWorkSpace(a) ? 'Lavoro, assegnati a te' : 'Casa'})
                  </option>
                ))}
            </Select>
            <p className="text-sm text-slate-500">Gli impegni importati non hanno promemoria e non mandano avvisi agli altri membri.</p>
            <Button block size="lg" loading={progress !== null} onClick={doImport}>
              {progress !== null ? `Importo… ${progress}/${parsed.events.length}` : `Importa ${parsed.events.length} eventi`}
            </Button>
          </div>
        )}
      </Sheet>
    </>
  );
}
