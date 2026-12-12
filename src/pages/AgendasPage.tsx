import { useEffect, useState } from 'react';
import { Crown, Link2, LogOut, RefreshCw, Share2, ShieldCheck, ShieldOff, Trash2, UserMinus } from 'lucide-react';
import clsx from 'clsx';
import { Link, useSearchParams } from 'react-router-dom';
import { PageHeader } from '../components/PageHeader';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { ChipGroup } from '../components/ui/Chips';
import { Input, Select } from '../components/ui/Field';
import { Sheet } from '../components/ui/Sheet';
import { SpaceIcon } from '../components/Spaces';
import { useAuth } from '../contexts/AuthContext';
import { InviteSheet, type Invite } from '../components/InviteSheet';
import { useData } from '../contexts/DataContext';
import { useToast } from '../contexts/ToastContext';
import { createAgenda, deleteAgenda, inviteExpired, inviteLink, regenerateInvite, removeMember, setTitolare } from '../lib/agendas';
import { formatDateKey } from '../lib/time';
import { spaceLimit } from '../lib/plans';
import { canManage, isTitolare, isWorkSpace, roleOf, spaceKind, ROLE_LABELS, SPACE_STYLES } from '../lib/spaces';
import { updateProfile } from '../lib/profile';
import { errorMessage } from '../lib/errors';
import type { Agenda, SpaceKind } from '../lib/types';

const KIND_INFO: Record<SpaceKind, { title: string; text: string; placeholder: string }> = {
  casa: {
    title: 'Casa',
    text: 'Per la famiglia: tutti i familiari vedono e modificano gli stessi impegni. Il titolare della tua azienda non li vede mai.',
    placeholder: 'Es. Famiglia Rossi',
  },
  lavoro: {
    title: 'Lavoro',
    text: 'Per la tua azienda: i titolari vedono gli impegni di lavoro di tutti i dipendenti e possono assegnarne di nuovi. Gli impegni di casa e personali dei dipendenti restano privati.',
    placeholder: 'Es. Rossi Srl',
  },
};

export default function AgendasPage() {
  const { user } = useAuth();
  const { agendas, profile, defaultAgendaId, effectivePlan } = useData();
  const toast = useToast();
  const [name, setName] = useState('');
  const [kind, setKind] = useState<SpaceKind>('casa');
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [invite, setInvite] = useState<Invite | null>(null);
  const [params, setParams] = useSearchParams();
  const [confirm, setConfirm] = useState<{ agenda: Agenda; action: 'delete' | 'leave' } | null>(null);
  const myName = profile?.displayName || user?.displayName || user?.email || 'Utente';
  const uid = user?.uid;
  const work = agendas.filter(isWorkSpace);
  const home = agendas.filter((a) => !isWorkSpace(a));

  const run = async (key: string, fn: () => Promise<unknown>, ok: string) => {
    setBusy(key);
    try {
      await fn();
      toast.success(ok);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const create = async () => {
    if (!user) return;
    if (name.trim().length < 2) return toast.error(kind === 'lavoro' ? 'Scrivi il nome dell’azienda.' : 'Dai un nome all’agenda (es. Famiglia).');
    const mine = agendas.filter((a) => a.ownerId === user.uid && (isWorkSpace(a) ? 'lavoro' : 'casa') === kind).length;
    if (mine >= spaceLimit(effectivePlan, kind)) {
      return toast.error(
        kind === 'lavoro' ? 'Con il piano Gratis puoi creare un solo spazio Lavoro. Passa al piano Lavoro da Impostazioni › Piano.' : 'Con il piano Gratis puoi creare un solo spazio Casa. Passa al piano Famiglia da Impostazioni › Piano.',
      );
    }
    setCreating(true);
    try {
      const id = await createAgenda(user.uid, myName, name, kind);
      if (!defaultAgendaId) await updateProfile(user.uid, { defaultAgendaId: id });
      setName('');
      toast.success(kind === 'lavoro' ? 'Spazio Lavoro creato. Ora invita i dipendenti con il link.' : 'Agenda di casa creata. Ora invita la famiglia con il link.');
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setCreating(false);
    }
  };

  const share = async (agenda: Agenda) => {
    let code = agenda.inviteCode;
    if (inviteExpired(agenda.inviteExpiresAt)) {
      if (!canManage(agenda, uid)) return toast.error('Il link di invito è scaduto: chiedi a chi gestisce lo spazio di crearne uno nuovo.');
      try {
        code = await regenerateInvite(agenda, myName);
      } catch (e) {
        return toast.error(errorMessage(e));
      }
    }
    const url = inviteLink(code);
    const work = isWorkSpace(agenda);
    const text = work ? `Entra nello spazio Lavoro “${agenda.name}” su Agendly` : `Unisciti all’agenda di casa “${agenda.name}” su Agendly`;
    setInvite({ name: agenda.name, url, text, who: work ? 'dipendenti' : 'familiari' });
  };

  // Arrivo dal primo avvio (?invita=<id>): appena lo spazio è salvato si apre l'invito.
  const toInvite = params.get('invita');
  useEffect(() => {
    if (!toInvite) return;
    const a = agendas.find((x) => x.id === toInvite && !x.pending);
    if (!a) return;
    setParams({}, { replace: true });
    void share(a);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toInvite, agendas]);

  const confirmAction = async () => {
    if (!confirm || !user) return;
    const { agenda, action } = confirm;
    setConfirm(null);
    if (defaultAgendaId === agenda.id) await updateProfile(user.uid, { defaultAgendaId: null }).catch(console.error);
    if (action === 'delete') await run(agenda.id, () => deleteAgenda(agenda), 'Agenda eliminata');
    else await run(agenda.id, () => removeMember(agenda, user.uid), 'Sei uscito dall’agenda');
  };

  const renderAgenda = (a: Agenda) => {
    const owner = a.ownerId === uid;
    const manager = canManage(a, uid);
    const k = spaceKind(a);
    const myRole = uid ? roleOf(a, uid) : 'familiare';
    return (
      <Card key={a.id} className="mb-4 p-5">
        <div className="mb-3 flex items-center gap-3">
          <span className={clsx('flex h-10 w-10 items-center justify-center rounded-xl', SPACE_STYLES[k])}>
            <SpaceIcon kind={k} className="h-5 w-5" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate font-semibold text-ink dark:text-slate-100">{a.name}</p>
            <p className="text-xs text-slate-500">
              {KIND_INFO[k].title} · {a.members.length} {a.members.length === 1 ? 'membro' : 'membri'} · sei {ROLE_LABELS[myRole].toLowerCase()}
              {defaultAgendaId === a.id ? ' · predefinita' : ''}
            </p>
          </div>
          {isTitolare(a, uid) && (
            <Link to={`/team?spazio=${a.id}`} className="rounded-full bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300">
              Vedi team
            </Link>
          )}
        </div>
        <ul className="mb-4 divide-y divide-slate-100 dark:divide-night-border">
          {a.members.map((m) => {
            const role = roleOf(a, m);
            const memberName = a.memberNames[m] ?? 'Membro';
            return (
              <li key={m} className="flex items-center gap-2 py-2 text-sm">
                <span className="flex-1 text-ink dark:text-slate-200">
                  {memberName}
                  {m === uid ? ' (tu)' : ''}
                </span>
                {k === 'lavoro' && (
                  <span className={clsx('rounded-full px-2 py-0.5 text-xs font-semibold', role === 'titolare' ? 'bg-indigo-100 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-300' : 'bg-slate-100 text-slate-600 dark:bg-white/10 dark:text-slate-300')}>
                    {ROLE_LABELS[role]}
                  </span>
                )}
                {m === a.ownerId && <Crown className="h-4 w-4 text-warning" aria-label="Fondatore" />}
                {owner && k === 'lavoro' && m !== a.ownerId && (
                  <button
                    type="button"
                    aria-label={role === 'titolare' ? `Rendi ${memberName} dipendente` : `Rendi ${memberName} titolare`}
                    title={role === 'titolare' ? 'Rendi dipendente' : 'Rendi titolare'}
                    className="rounded-full p-1.5 text-slate-400 hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-indigo-500/10"
                    onClick={() =>
                      run(`role-${a.id}-${m}`, () => setTitolare(a, m, role !== 'titolare'), role === 'titolare' ? `${memberName} ora è dipendente` : `${memberName} ora è titolare e vede gli impegni di lavoro del team`)
                    }
                  >
                    {role === 'titolare' ? <ShieldOff className="h-4 w-4" /> : <ShieldCheck className="h-4 w-4" />}
                  </button>
                )}
                {manager && m !== a.ownerId && m !== uid && (owner || role !== 'titolare') && (
                  <button
                    type="button"
                    aria-label={`Rimuovi ${memberName}`}
                    className="rounded-full p-1.5 text-slate-400 hover:bg-red-50 hover:text-urgent dark:hover:bg-red-500/10"
                    onClick={() => run(a.id, () => removeMember(a, m, myName), 'Membro rimosso. Il link di invito è stato rinnovato')}
                  >
                    <UserMinus className="h-4 w-4" />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
        {a.inviteExpiresAt && (
          <p className="mb-2 text-xs text-slate-500">
            {inviteExpired(a.inviteExpiresAt)
              ? manager
                ? 'Il link di invito è scaduto: premendo “Invita” ne crei uno nuovo.'
                : 'Il link di invito è scaduto.'
              : `Il link di invito vale fino al ${formatDateKey(a.inviteExpiresAt.toDate().toISOString().slice(0, 10), 'd MMMM')}.`}
          </p>
        )}
        <div className="grid gap-2 sm:grid-cols-2">
          <Button icon={<Share2 className="h-4 w-4" />} onClick={() => share(a)}>
            {k === 'lavoro' ? 'Invita dipendenti' : 'Invita familiari'}
          </Button>
          {manager && (
            <Button variant="secondary" icon={<RefreshCw className="h-4 w-4" />} loading={busy === `code-${a.id}`} onClick={() => run(`code-${a.id}`, () => regenerateInvite(a, myName), 'Nuovo link creato: quello vecchio non funziona più')}>
              Nuovo link
            </Button>
          )}
          {owner ? (
            <Button variant="ghost" className="text-urgent sm:col-span-2" icon={<Trash2 className="h-4 w-4" />} loading={busy === a.id} onClick={() => setConfirm({ agenda: a, action: 'delete' })}>
              Elimina {k === 'lavoro' ? 'spazio Lavoro' : 'agenda'}
            </Button>
          ) : (
            <Button variant="ghost" className={clsx('text-urgent', !manager && 'sm:col-span-1', manager && 'sm:col-span-2')} icon={<LogOut className="h-4 w-4" />} loading={busy === a.id} onClick={() => setConfirm({ agenda: a, action: 'leave' })}>
              Esci
            </Button>
          )}
        </div>
      </Card>
    );
  };

  return (
    <>
      <PageHeader title="Casa e Lavoro" back />
      <p className="mb-4 text-sm text-slate-600 dark:text-slate-300">
        Un’unica agenda per casa e lavoro. Gli impegni di <strong>Casa</strong> li vede solo la famiglia, quelli di <strong>Lavoro</strong> li vedono i titolari della tua azienda. La tua agenda personale resta sempre privata.
      </p>

      {agendas.length > 0 && (
        <Card className="mb-4 p-5">
          <Select
            label="Nuovi impegni in"
            value={defaultAgendaId ?? ''}
            onChange={(e) => user && updateProfile(user.uid, { defaultAgendaId: e.target.value || null }).then(() => toast.success('Agenda predefinita aggiornata'))}
            hint="L’agenda proposta quando aggiungi un impegno. Puoi sempre cambiarla dal modulo."
          >
            <option value="">Personale (privata)</option>
            {agendas.map((a) => (
              <option key={a.id} value={a.id}>
                {isWorkSpace(a) ? 'Lavoro' : 'Casa'} · {a.name}
              </option>
            ))}
          </Select>
        </Card>
      )}

      {work.length > 0 && <h2 className="mb-2 mt-6 text-sm font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Lavoro</h2>}
      {work.map(renderAgenda)}
      {home.length > 0 && <h2 className="mb-2 mt-6 text-sm font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Casa</h2>}
      {home.map(renderAgenda)}

      <Card className="mt-6 space-y-4 p-5">
        <p className="flex items-center gap-2 font-semibold text-ink dark:text-slate-100">
          <Link2 className="h-5 w-5 text-brand" /> Crea uno spazio condiviso
        </p>
        <ChipGroup<SpaceKind>
          label="Tipo"
          value={kind}
          onChange={setKind}
          options={[
            { value: 'casa', label: 'Casa', icon: <SpaceIcon kind="casa" /> },
            { value: 'lavoro', label: 'Lavoro', icon: <SpaceIcon kind="lavoro" /> },
          ]}
        />
        <p className="text-sm text-slate-500">{KIND_INFO[kind].text}</p>
        <div className="flex items-end gap-2">
          <div className="flex-1">
            <Input label={kind === 'lavoro' ? 'Nome azienda' : 'Nome'} value={name} onChange={(e) => setName(e.target.value)} placeholder={KIND_INFO[kind].placeholder} maxLength={60} />
          </div>
          <Button className="h-12" loading={creating} onClick={create}>
            Crea
          </Button>
        </div>
        {kind === 'lavoro' && <p className="text-xs text-slate-500">Diventi titolare. Potrai nominare altri titolari tra i dipendenti.</p>}
      </Card>

      <Sheet open={!!confirm} onClose={() => setConfirm(null)} title={confirm?.action === 'delete' ? 'Eliminare l’agenda?' : 'Uscire dall’agenda?'}>
        <p className="mb-5 text-sm text-slate-600 dark:text-slate-300">
          {confirm?.action === 'delete'
            ? `“${confirm.agenda.name}” e tutti i suoi impegni verranno eliminati per tutti i membri.`
            : `Non vedrai più gli impegni di “${confirm?.agenda.name}”. Potrai rientrare con un nuovo invito.`}
        </p>
        <div className="flex gap-3">
          <Button variant="ghost" size="lg" block onClick={() => setConfirm(null)}>
            Annulla
          </Button>
          <Button variant="danger" size="lg" block onClick={confirmAction}>
            {confirm?.action === 'delete' ? 'Elimina' : 'Esci'}
          </Button>
        </div>
      </Sheet>
      <InviteSheet invite={invite} onClose={() => setInvite(null)} />
    </>
  );
}
