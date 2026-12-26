import { useEffect, useRef, useState } from 'react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { Copy, ExternalLink, Link2, Link2Off } from 'lucide-react';
import { Card } from './ui/Card';
import { Button } from './ui/Button';
import { Select } from './ui/Field';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import { useToast } from '../contexts/ToastContext';
import { getCallable, getFirebase } from '../lib/firebase';
import { isWorkSpace } from '../lib/spaces';
import { errorMessage } from '../lib/errors';

const TACCA_URL = 'https://tacca.framelabweb.it';

interface TaccaLink {
  agendaId: string | null;
  lastSyncAt: Date | null;
}

/** Impostazioni › Tacca: allenamenti in agenda personale e lista della spesa in comune. */
export function TaccaSection() {
  const { user } = useAuth();
  const { agendas } = useData();
  const toast = useToast();
  const [link, setLink] = useState<TaccaLink | null | undefined>(undefined);
  const [listId, setListId] = useState('');
  const [token, setToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const uid = user?.uid;

  useEffect(() => {
    if (!uid) return;
    return onSnapshot(
      query(collection(getFirebase().db, 'taccaLinks'), where('uid', '==', uid)),
      (snap) => {
        const d = snap.docs[0]?.data({ serverTimestamps: 'estimate' });
        setLink(d ? { agendaId: d.agendaId ?? null, lastSyncAt: d.lastSyncAt?.toDate?.() ?? null } : null);
      },
      () => setLink(null),
    );
  }, [uid]);

  // Tacca apre /impostazioni?tacca=1: si arriva direttamente qui
  const loaded = link !== undefined;
  useEffect(() => {
    if (loaded && new URLSearchParams(window.location.search).has('tacca')) box.current?.scrollIntoView({ block: 'center' });
  }, [loaded]);

  if (!uid || link === undefined) return null;

  const set = async (enable: boolean) => {
    setBusy(true);
    try {
      const call = await getCallable<{ enable: boolean; agendaId: string | null }, { token: string | null }>('linkTacca');
      setToken((await call({ enable, agendaId: listId || null })).data.token);
      if (!enable) toast.success('Tacca scollegata');
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    if (!token) return;
    try {
      await navigator.clipboard.writeText(token);
      toast.success('Codice copiato');
    } catch {
      toast.error('Copia non riuscita: tieni premuto sul codice per copiarlo.');
    }
  };

  const casa = agendas.filter((a) => !a.pending && !isWorkSpace(a));
  const listName = casa.find((a) => a.id === link?.agendaId)?.name ?? 'Solo io';

  return (
    <div ref={box}>
      <Card className="space-y-4 p-5">
        <div>
          <p className="font-medium text-ink dark:text-slate-100">{link && !token ? 'Tacca è collegata' : 'Collega Tacca'}</p>
          <p className="text-sm text-slate-500">
            {link && !token
              ? `Lista della spesa: ${listName}. ${link.lastSyncAt ? `Ultimo aggiornamento: ${link.lastSyncAt.toLocaleString('it-IT', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}.` : 'In attesa del primo aggiornamento da Tacca.'}`
              : 'Gli allenamenti arrivano nella tua agenda personale e la spesa della settimana nella lista che scegli. Le spunte valgono in tutte e due le app.'}
          </p>
        </div>
        {token ? (
          <div className="space-y-3">
            <a href={`${TACCA_URL}/#agendly-${token}`} target="_blank" rel="noreferrer" className="block">
              <Button block size="lg" icon={<ExternalLink className="h-5 w-5" />}>
                Apri Tacca e conferma
              </Button>
            </a>
            <p className="text-sm text-slate-500">Se usi Tacca dalla schermata Home, copia il codice e incollalo in Tacca › Profilo › Collega Agendly. Il codice si vede solo adesso.</p>
            <p className="select-all break-all rounded-xl bg-slate-100 p-3 font-mono text-sm text-ink dark:bg-white/5 dark:text-slate-100">{token}</p>
            <Button size="sm" variant="ghost" icon={<Copy className="h-4 w-4" />} onClick={copy}>
              Copia codice
            </Button>
          </div>
        ) : link ? (
          <Button size="sm" variant="ghost" icon={<Link2Off className="h-4 w-4" />} loading={busy} onClick={() => set(false)}>
            Scollega e togli da Agendly
          </Button>
        ) : (
          <>
            {casa.length > 0 && (
              <Select label="Lista della spesa" value={listId} onChange={(e) => setListId(e.target.value)} hint="Una lista di Casa la vedono tutti i familiari. Gli allenamenti restano sempre privati.">
                <option value="">Solo io</option>
                {casa.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </Select>
            )}
            <Button icon={<Link2 className="h-5 w-5" />} loading={busy} onClick={() => set(true)}>
              Collega Tacca
            </Button>
          </>
        )}
      </Card>
    </div>
  );
}
