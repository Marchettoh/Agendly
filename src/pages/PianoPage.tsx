import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Check, CreditCard, Sparkles } from 'lucide-react';
import clsx from 'clsx';
import { PageHeader } from '../components/PageHeader';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { Segmented } from '../components/ui/Chips';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import { useToast } from '../contexts/ToastContext';
import { openBillingPortal, startCheckout } from '../lib/billing';
import { billingEnabled, memberLimit, PLANS, planName, spaceLimit, type Interval, type Plan } from '../lib/plans';
import { isWorkSpace } from '../lib/spaces';
import { formatInTz } from '../lib/time';
import { errorMessage } from '../lib/errors';

const ACTIVE = ['active', 'trialing', 'past_due'];

/** Impostazioni › Piano e fatturazione: piano attuale, utilizzo, acquisto e gestione dell'abbonamento. */
export default function PianoPage() {
  const { user } = useAuth();
  const { entitlements: ent, limitsActive, agendas, timezone } = useData();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [interval, setInterval] = useState<Interval>(ent.interval ?? 'anno');
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    const esito = params.get('esito');
    if (!esito) return;
    if (esito === 'ok') toast.success('Grazie! Il piano si attiva in pochi secondi.');
    else toast.show('Acquisto annullato: nessun addebito.');
    setParams({}, { replace: true });
  }, [params, setParams, toast]);

  const date = (t: { toDate(): Date } | null) => (t ? formatInTz(t.toDate(), timezone, 'd MMMM yyyy') : '');
  const subscribed = ACTIVE.includes(ent.status);
  const current: Plan = subscribed ? ent.plan : 'gratis';

  let statusLine = limitsActive ? 'Piano gratuito, senza scadenza.' : 'Durante la beta tutte le funzioni sono gratuite per tutti.';
  if (subscribed) {
    if (ent.status === 'past_due') statusLine = 'Pagamento non riuscito: aggiorna il metodo di pagamento per non perdere il piano.';
    else if (ent.status === 'trialing') statusLine = `Prova gratuita fino al ${date(ent.trialEnd)}${ent.cancelAtPeriodEnd ? ', poi torni al piano Gratis.' : ', poi parte l’abbonamento.'}`;
    else if (ent.cancelAtPeriodEnd) statusLine = `Disdetto: resta attivo fino al ${date(ent.currentPeriodEnd)}, poi torni al piano Gratis.`;
    else statusLine = `Si rinnova il ${date(ent.currentPeriodEnd)} (${ent.interval === 'anno' ? 'annuale' : 'mensile'}).`;
  }

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
    } catch (e) {
      toast.error(errorMessage(e, 'Il pagamento non è disponibile in questo momento. Riprova tra poco.'));
      setBusy(null);
    }
  };

  const owned = agendas.filter((a) => a.ownerId === user?.uid);
  const usage = (['casa', 'lavoro'] as const).map((kind) => {
    const spaces = owned.filter((a) => (isWorkSpace(a) ? 'lavoro' : 'casa') === kind);
    return { kind, spaces, maxSpaces: spaceLimit(current, kind), maxPeople: memberLimit(current, kind) };
  });

  return (
    <>
      <PageHeader title="Piano e fatturazione" back />

      <Card className="mb-6 p-5">
        <div className="flex items-start gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-brand-light text-brand dark:bg-blue-500/15 dark:text-blue-300">
            <Sparkles className="h-5 w-5" />
          </span>
          <div className="flex-1">
            <p className="text-sm text-slate-500">Il tuo piano</p>
            <p className="text-xl font-bold text-ink dark:text-white">{planName(current)}</p>
            <p className={clsx('mt-1 text-sm', ent.status === 'past_due' ? 'font-medium text-urgent' : 'text-slate-600 dark:text-slate-300')}>{statusLine}</p>
          </div>
        </div>
        {limitsActive && (
          <ul className="mt-4 space-y-1 text-sm text-slate-600 dark:text-slate-300">
            {usage.map((u) => (
              <li key={u.kind}>
                Spazi {u.kind === 'casa' ? 'Casa' : 'Lavoro'} creati da te: {u.spaces.length}
                {Number.isFinite(u.maxSpaces) ? ` di ${u.maxSpaces}` : ''}
                {u.spaces.map((a) => ` · ${a.name}: ${a.members.length}/${u.maxPeople} persone`).join('')}
              </li>
            ))}
          </ul>
        )}
        {billingEnabled && ent.stripeCustomerId && (
          <Button className="mt-4" variant="outline" icon={<CreditCard className="h-4 w-4" />} loading={busy === 'portal'} onClick={() => run('portal', openBillingPortal)}>
            Gestisci abbonamento, fatture e pagamento
          </Button>
        )}
      </Card>

      <div className="mb-4">
        <Segmented
          ariaLabel="Periodicità"
          value={interval}
          onChange={setInterval}
          options={[
            { value: 'mese', label: 'Mensile' },
            { value: 'anno', label: 'Annuale · 2 mesi gratis' },
          ]}
        />
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        {PLANS.map((p) => {
          const isCurrent = p.id === current;
          return (
            <Card key={p.id} className={clsx('flex flex-col p-5', isCurrent && 'border-brand ring-2 ring-brand/20')}>
              <p className="text-lg font-bold text-ink dark:text-white">{p.name}</p>
              <p className="mb-3 text-sm text-slate-500">{p.tagline}</p>
              <p className="text-2xl font-bold text-brand-dark dark:text-white">{p.price[interval]}</p>
              <p className="mb-4 text-xs text-slate-500">{p.vat}</p>
              <ul className="mb-5 flex-1 space-y-2 text-sm text-slate-700 dark:text-slate-300">
                {p.features.map((f) => (
                  <li key={f} className="flex gap-2">
                    <Check className="mt-0.5 h-4 w-4 shrink-0 text-success" /> {f}
                  </li>
                ))}
              </ul>
              {isCurrent ? (
                <Button variant="secondary" disabled block>
                  Piano attuale
                </Button>
              ) : p.id === 'gratis' ? null : !billingEnabled ? (
                <Button variant="outline" disabled block>
                  Disponibile al lancio
                </Button>
              ) : subscribed ? (
                <Button variant="outline" block loading={busy === 'portal'} onClick={() => run('portal', openBillingPortal)}>
                  Cambia piano
                </Button>
              ) : (
                <Button block loading={busy === p.id} onClick={() => run(p.id, () => startCheckout(p.id as Exclude<Plan, 'gratis'>, interval))}>
                  {ent.trialUsed ? `Attiva ${p.name}` : 'Prova gratis 30 giorni'}
                </Button>
              )}
            </Card>
          );
        })}
      </div>

      <p className="mt-6 text-center text-xs text-slate-500">
        Pagamenti sicuri con Stripe. Puoi disdire quando vuoi: il piano resta attivo fino alla fine del periodo pagato.{' '}
        <a href="/termini.html" target="_blank" rel="noopener" className="underline">
          Termini di servizio
        </a>
      </p>
    </>
  );
}
