import { useState } from 'react';
import { Download, FileText, KeyRound, Trash2 } from 'lucide-react';
import { sendPasswordResetEmail } from 'firebase/auth';
import { Card } from './ui/Card';
import { Button } from './ui/Button';
import { Input } from './ui/Field';
import { Sheet } from './ui/Sheet';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import { useToast } from '../contexts/ToastContext';
import { deleteMyAccount, exportMyData, usesPassword } from '../lib/account';
import { getFirebase } from '../lib/firebase';
import { errorMessage } from '../lib/errors';

const row = 'flex w-full items-center gap-3 px-5 py-4 text-left transition hover:bg-slate-50 disabled:opacity-60 dark:hover:bg-white/5';

/** Impostazioni › Account: password, esporta dati, documenti legali, elimina account. */
export function AccountSection() {
  const { user } = useAuth();
  const { profile, items, agendas } = useData();
  const toast = useToast();
  const [busy, setBusy] = useState<'reset' | 'export' | 'delete' | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  if (!user) return null;
  const withPassword = usesPassword(user);
  const founded = agendas.filter((a) => a.ownerId === user.uid);

  const resetPassword = async () => {
    setBusy('reset');
    try {
      await sendPasswordResetEmail(getFirebase().auth, user.email ?? '');
      toast.success(`Ti abbiamo inviato il link per cambiare password a ${user.email}.`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const exportData = async () => {
    setBusy('export');
    try {
      await exportMyData(user, profile, items, agendas);
      toast.success('Download avviato: un file con tutti i tuoi dati e uno da importare nel calendario.');
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    setError(null);
    setBusy('delete');
    try {
      await deleteMyAccount(user, withPassword ? password : undefined);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(null);
    }
  };

  return (
    <>
      <Card className="divide-y divide-slate-100 overflow-hidden p-0 dark:divide-night-border">
        {withPassword && (
          <button type="button" className={row} onClick={resetPassword} disabled={busy === 'reset'}>
            <KeyRound className="h-5 w-5 text-slate-400" />
            <span className="flex-1">
              <span className="block font-medium text-ink dark:text-slate-100">Cambia password</span>
              <span className="text-sm text-slate-500">Ricevi via email il link per sceglierne una nuova</span>
            </span>
          </button>
        )}
        <button type="button" className={row} onClick={exportData} disabled={busy === 'export'}>
          <Download className="h-5 w-5 text-slate-400" />
          <span className="flex-1">
            <span className="block font-medium text-ink dark:text-slate-100">Scarica i miei dati</span>
            <span className="text-sm text-slate-500">Tutti i tuoi dati (JSON) e gli impegni in formato calendario (.ics)</span>
          </span>
        </button>
        <div className={row}>
          <FileText className="h-5 w-5 text-slate-400" />
          <span className="flex flex-1 flex-wrap gap-x-4 gap-y-1 text-sm font-medium">
            <a href="/termini.html" target="_blank" rel="noopener" className="text-brand hover:underline">
              Termini di servizio
            </a>
            <a href="/privacy.html" target="_blank" rel="noopener" className="text-brand hover:underline">
              Privacy policy
            </a>
            <a href="/cookie.html" target="_blank" rel="noopener" className="text-brand hover:underline">
              Cookie policy
            </a>
          </span>
        </div>
        <button type="button" className={`${row} text-urgent`} onClick={() => setConfirmOpen(true)}>
          <Trash2 className="h-5 w-5" />
          <span className="flex-1">
            <span className="block font-medium">Elimina account</span>
            <span className="text-sm text-slate-500">Cancella definitivamente account e dati</span>
          </span>
        </button>
      </Card>

      <Sheet open={confirmOpen} onClose={() => busy !== 'delete' && setConfirmOpen(false)} title="Eliminare l’account?">
        <div className="space-y-4 text-sm text-slate-600 dark:text-slate-300">
          <p>Verranno cancellati per sempre il tuo profilo, gli impegni personali, la tua lista e i dispositivi collegati. Non si può annullare.</p>
          {agendas.length > 0 && (
            <p>
              Uscirai da {agendas.length === 1 ? 'uno spazio condiviso' : `${agendas.length} spazi condivisi`}: gli impegni che hai inserito restano agli altri membri.
              {founded.length > 0 && ' Gli spazi che hai creato passano a un altro titolare o familiare; se eri da solo vengono eliminati.'}
            </p>
          )}
          <p>Se vuoi una copia, usa prima “Scarica i miei dati”.</p>
          {withPassword ? (
            <Input label="Password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          ) : (
            <p className="font-medium">Ti chiederemo di confermare con Google.</p>
          )}
          <Input label='Scrivi "ELIMINA" per confermare' value={typed} onChange={(e) => setTyped(e.target.value)} autoCapitalize="characters" />
          {error && (
            <p role="alert" className="rounded-xl bg-red-50 px-3 py-2 text-urgent dark:bg-red-500/10 dark:text-red-300">
              {error}
            </p>
          )}
          <div className="flex gap-3">
            <Button variant="ghost" size="lg" block disabled={busy === 'delete'} onClick={() => setConfirmOpen(false)}>
              Annulla
            </Button>
            <Button
              variant="danger"
              size="lg"
              block
              loading={busy === 'delete'}
              disabled={typed.trim().toUpperCase() !== 'ELIMINA' || (withPassword && !password)}
              onClick={remove}
            >
              Elimina
            </Button>
          </div>
        </div>
      </Sheet>
    </>
  );
}
