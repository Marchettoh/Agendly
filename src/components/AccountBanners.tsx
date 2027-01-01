import { useEffect, useState } from 'react';
import { FileCheck2, MailWarning } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import { useToast } from '../contexts/ToastContext';
import { Button } from './ui/Button';
import { TERMS_VERSION, markVerificationSent, secondsUntilResend, sendVerification, usesPassword } from '../lib/account';
import { acceptTerms } from '../lib/profile';
import { errorMessage } from '../lib/errors';

const box = 'mt-4 flex flex-col gap-3 rounded-2xl border px-4 py-3 text-sm sm:flex-row sm:items-center';

/**
 * Avvisi sull'account: email da verificare (solo account con password) e Termini da accettare
 * (account creati prima dei Termini o dopo un loro aggiornamento).
 */
export function AccountBanners() {
  const { user } = useAuth();
  const { profile } = useData();
  const toast = useToast();
  const [busy, setBusy] = useState<'mail' | 'check' | 'terms' | null>(null);
  const [verified, setVerified] = useState(false);
  const [wait, setWait] = useState(() => secondsUntilResend());

  useEffect(() => {
    if (wait <= 0) return;
    const t = window.setTimeout(() => setWait(secondsUntilResend()), 1000);
    return () => window.clearTimeout(t);
  }, [wait]);

  if (!user) return null;
  const needsVerify = usesPassword(user) && !user.emailVerified && !verified;
  const needsTerms = !!profile && profile.termsVersion !== TERMS_VERSION;
  if (!needsVerify && !needsTerms) return null;

  const run = async (kind: 'mail' | 'check' | 'terms', fn: () => Promise<void>) => {
    setBusy(kind);
    try {
      await fn();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      {needsTerms && (
        <div className={`${box} border-brand/20 bg-brand-light text-ink dark:border-blue-500/20 dark:bg-blue-500/10 dark:text-slate-100`}>
          <FileCheck2 className="h-5 w-5 shrink-0 text-brand" />
          <p className="flex-1">
            Abbiamo pubblicato i{' '}
            <a href="/termini.html" target="_blank" rel="noopener" className="font-semibold text-brand underline">
              Termini di servizio
            </a>{' '}
            e aggiornato la{' '}
            <a href="/privacy.html" target="_blank" rel="noopener" className="font-semibold text-brand underline">
              Privacy policy
            </a>
            . Per continuare a usare Agendly accettali.
          </p>
          <Button size="sm" loading={busy === 'terms'} onClick={() => run('terms', () => acceptTerms(user.uid, TERMS_VERSION))}>
            Accetto
          </Button>
        </div>
      )}
      {needsVerify && (
        <div className={`${box} border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-500/20 dark:bg-amber-500/10 dark:text-amber-100`}>
          <MailWarning className="h-5 w-5 shrink-0" />
          <p className="flex-1">
            Conferma il tuo indirizzo <strong>{user.email}</strong> dal link che ti abbiamo inviato: serve per recuperare l’account e ricevere gli avvisi importanti.
          </p>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="ghost"
              loading={busy === 'check'}
              onClick={() =>
                run('check', async () => {
                  await user.reload();
                  if (user.emailVerified) {
                    await user.getIdToken(true);
                    setVerified(true);
                    toast.success('Email confermata, grazie!');
                  } else toast.error('Non risulta ancora confermata. Controlla anche lo spam.');
                })
              }
            >
              Fatto
            </Button>
            <Button
              size="sm"
              variant="outline"
              loading={busy === 'mail'}
              disabled={wait > 0}
              onClick={() =>
                run('mail', async () => {
                  try {
                    await sendVerification(user);
                    toast.success('Email inviata. Se non la trovi, guarda anche nello spam.');
                  } catch (e) {
                    // Firebase limita gli invii ravvicinati allo stesso indirizzo.
                    if ((e as { code?: string }).code !== 'auth/too-many-requests') throw e;
                    toast.error('Ti abbiamo già mandato l’email da poco: controlla anche nello spam, oppure riprova tra qualche minuto.');
                  }
                  markVerificationSent();
                  setWait(secondsUntilResend());
                })
              }
            >
              {wait > 0 ? `Invia di nuovo (${wait}s)` : 'Invia di nuovo'}
            </Button>
          </div>
        </div>
      )}
    </>
  );
}
