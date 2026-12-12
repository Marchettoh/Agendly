import { useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { Briefcase, Home, User, X } from 'lucide-react';
import clsx from 'clsx';
import { Button } from './ui/Button';
import { Input } from './ui/Field';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import { useToast } from '../contexts/ToastContext';
import { createAgenda } from '../lib/agendas';
import { updateProfile } from '../lib/profile';
import { errorMessage } from '../lib/errors';
import type { SpaceKind } from '../lib/types';

const key = (uid: string) => `agendly.inizia.${uid}`;

/**
 * Primo avvio: chi non ha ancora spazi sceglie come usare Agendly. Casa o Lavoro creano lo spazio
 * e aprono subito l'invito (QR / WhatsApp); "Solo io" chiude la scheda per sempre.
 */
export function GetStartedCard() {
  const { user } = useAuth();
  const { agendas, agendasReady, profile } = useData();
  const toast = useToast();
  const navigate = useNavigate();
  const [hidden, setHidden] = useState(() => (user ? localStorage.getItem(key(user.uid)) === '1' : true));
  const [kind, setKind] = useState<SpaceKind | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  if (!user || hidden || !agendasReady || agendas.length > 0) return null;
  const myName = profile?.displayName || user.displayName || '';

  const dismiss = () => {
    localStorage.setItem(key(user.uid), '1');
    setHidden(true);
  };

  const pick = (k: SpaceKind) => {
    setKind(k);
    const first = myName.split(' ')[0];
    setName(k === 'casa' ? (first ? `Famiglia di ${first}` : 'Famiglia') : '');
  };

  const create = async () => {
    if (!kind || !name.trim()) return;
    setBusy(true);
    try {
      const id = await createAgenda(user.uid, myName, name.trim(), kind);
      await updateProfile(user.uid, { defaultAgendaId: id });
      localStorage.setItem(key(user.uid), '1');
      navigate(`/agende?invita=${id}`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const option = (k: SpaceKind | 'solo', icon: ReactNode, title: string, text: string) => (
    <button
      onClick={() => (k === 'solo' ? dismiss() : pick(k))}
      className={clsx(
        'flex w-full items-center gap-3 rounded-2xl border p-3 text-left transition',
        kind === k ? 'border-brand bg-brand-light dark:bg-blue-500/10' : 'border-slate-200 hover:border-brand/40 dark:border-night-border',
      )}
    >
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white text-brand shadow-sm dark:bg-night">{icon}</span>
      <span>
        <span className="block font-semibold text-ink dark:text-slate-100">{title}</span>
        <span className="block text-sm text-slate-500 dark:text-slate-400">{text}</span>
      </span>
    </button>
  );

  return (
    <section className="relative mb-5 rounded-2xl border border-slate-100 bg-white p-4 shadow-card dark:border-night-border dark:bg-night-card dark:shadow-none">
      <button onClick={dismiss} aria-label="Chiudi" className="absolute right-2 top-2 rounded-full p-2 text-slate-400 hover:bg-slate-100 dark:hover:bg-white/5">
        <X className="h-4 w-4" />
      </button>
      <h2 className="mb-1 pr-8 text-lg font-bold text-brand-dark dark:text-white">Con chi userai Agendly?</h2>
      <p className="mb-3 text-sm text-slate-500 dark:text-slate-400">Puoi sempre aggiungere altri spazi da Impostazioni › Casa e Lavoro.</p>
      <div className="space-y-2">
        {option('casa', <Home className="h-5 w-5" />, 'Con la famiglia', 'Un’agenda di casa condivisa con i familiari')}
        {option('lavoro', <Briefcase className="h-5 w-5" />, 'Con il mio team', 'Assegni impegni ai dipendenti, la loro vita privata resta privata')}
        {option('solo', <User className="h-5 w-5" />, 'Solo io', 'Agenda e promemoria personali')}
      </div>
      {kind && (
        <div className="mt-3 flex items-end gap-2">
          <div className="flex-1">
            <Input
              label={kind === 'casa' ? 'Nome dell’agenda di casa' : 'Nome dell’azienda o del team'}
              value={name}
              maxLength={60}
              placeholder={kind === 'casa' ? 'Es. Famiglia Rossi' : 'Es. Rossi Srl'}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <Button className="h-12" loading={busy} disabled={!name.trim()} onClick={create}>
            Crea e invita
          </Button>
        </div>
      )}
    </section>
  );
}
