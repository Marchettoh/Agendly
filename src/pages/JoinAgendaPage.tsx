import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Users } from 'lucide-react';
import clsx from 'clsx';
import { SpaceIcon } from '../components/Spaces';
import { SPACE_STYLES } from '../lib/spaces';
import { PageHeader } from '../components/PageHeader';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { EmptyState } from '../components/ui/EmptyState';
import { PageLoader } from '../components/ui/Spinner';
import { Toggle } from '../components/ui/Toggle';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import { useToast } from '../contexts/ToastContext';
import { getInvite, inviteExpired, joinAgenda, type InviteInfo } from '../lib/agendas';
import { updateProfile } from '../lib/profile';
import { errorMessage } from '../lib/errors';

export default function JoinAgendaPage() {
  const { code = '' } = useParams();
  const { user } = useAuth();
  const { agendas, profile, limitsActive } = useData();
  const toast = useToast();
  const navigate = useNavigate();
  const [invite, setInvite] = useState<InviteInfo | null | undefined>(undefined);
  const [makeDefault, setMakeDefault] = useState(true);
  const [joining, setJoining] = useState(false);

  useEffect(() => {
    getInvite(code)
      .then(setInvite)
      .catch(() => setInvite(null));
  }, [code]);

  if (invite === undefined) return <PageLoader />;
  if (!invite || inviteExpired(invite.expiresAt))
    return (
      <>
        <PageHeader title="Invito" back />
        <EmptyState icon={<Users className="h-8 w-8" />} title={invite ? 'Invito scaduto' : 'Invito non valido'} text={invite ? `Il link per entrare in “${invite.name}” è scaduto. Chiedi un nuovo invito a ${invite.ownerName}.` : 'Il link potrebbe essere scaduto. Chiedi un nuovo invito a chi gestisce l’agenda.'} action={<Link to="/oggi"><Button>Torna a Oggi</Button></Link>} />
      </>
    );

  const already = agendas.some((a) => a.id === invite.agendaId);
  const work = invite.kind === 'lavoro';

  const join = async () => {
    if (!user) return;
    setJoining(true);
    try {
      await joinAgenda(user.uid, profile?.displayName || user.displayName || user.email || 'Utente', code, invite.agendaId);
      if (makeDefault) await updateProfile(user.uid, { defaultAgendaId: invite.agendaId });
      toast.success(`Ora fai parte di “${invite.name}”`);
      navigate('/agende', { replace: true });
    } catch (e) {
      const full = limitsActive && (e as { code?: string })?.code === 'permission-denied';
      toast.error(
        full
          ? `“${invite.name}” ha raggiunto il numero massimo di persone del suo piano. Chiedi a ${invite.ownerName} di passare a un piano a pagamento.`
          : errorMessage(e, 'Impossibile entrare nell’agenda. Chiedi un nuovo invito.'),
      );
      setJoining(false);
    }
  };

  return (
    <>
      <PageHeader title="Invito" back />
      <Card className="p-6 text-center">
        <span className={clsx('mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl', SPACE_STYLES[work ? 'lavoro' : 'casa'])}>
          <SpaceIcon kind={work ? 'lavoro' : 'casa'} className="h-7 w-7" />
        </span>
        <h2 className="text-xl font-bold text-brand-dark dark:text-white">{invite.name}</h2>
        <p className="mt-1 text-sm text-slate-500">
          {work ? `${invite.ownerName} ti invita come dipendente nello spazio Lavoro.` : `${invite.ownerName} ti invita nell’agenda di casa.`}
        </p>
        <p className="mx-auto mt-3 max-w-sm rounded-xl bg-slate-50 px-3 py-2 text-left text-xs text-slate-600 dark:bg-white/5 dark:text-slate-300">
          {work
            ? 'I titolari vedranno solo gli impegni che aggiungi in questo spazio Lavoro e quelli che ti assegnano. I tuoi impegni personali e di casa restano privati.'
            : 'I familiari vedranno gli impegni di questa agenda di casa. Gli impegni di lavoro e quelli personali restano separati.'}
        </p>
        {already ? (
          <Link to="/agende" className="mt-6 block">
            <Button block size="lg">Fai già parte di questa agenda</Button>
          </Link>
        ) : (
          <>
            <label className="my-6 flex items-center justify-between gap-3 text-left text-sm text-ink dark:text-slate-200">
              <span>
                <span className="block font-medium">{work ? 'Usalo come agenda predefinita' : 'Usala come agenda predefinita'}</span>
                <span className="text-slate-500">I nuovi impegni verranno aggiunti qui</span>
              </span>
              <Toggle checked={makeDefault} onChange={setMakeDefault} label="Usala come agenda predefinita" />
            </label>
            <Button block size="lg" loading={joining} onClick={join}>
              Unisciti
            </Button>
          </>
        )}
      </Card>
    </>
  );
}
