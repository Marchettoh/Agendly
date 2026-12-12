import { useEffect, useState, type FormEvent } from 'react';
import { MessageCircle, Send, Trash2 } from 'lucide-react';
import { Card } from './ui/Card';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import { useToast } from '../contexts/ToastContext';
import { COMMENT_MAX, addComment, deleteComment, subscribeComments, type Comment } from '../lib/comments';
import { canManage } from '../lib/spaces';
import { errorMessage } from '../lib/errors';
import { formatInTz } from '../lib/time';
import type { Agenda } from '../lib/types';

/** Commenti su un impegno condiviso: chi vede l'impegno li legge e riceve un avviso per i nuovi. */
export function Comments({ agenda, itemId }: { agenda: Agenda; itemId: string }) {
  const { user } = useAuth();
  const { profile, timezone } = useData();
  const toast = useToast();
  const [list, setList] = useState<Comment[] | null>(null);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);

  useEffect(
    () =>
      subscribeComments(agenda.id, itemId, setList, (e) => {
        console.error(e);
        setList([]);
      }),
    [agenda.id, itemId],
  );

  if (!user) return null;
  const manager = canManage(agenda, user.uid);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim() || sending) return;
    setSending(true);
    try {
      await addComment(agenda.id, itemId, user.uid, profile?.displayName || user.displayName || user.email?.split('@')[0] || '', text);
      setText('');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSending(false);
    }
  };

  const remove = async (c: Comment) => {
    try {
      await deleteComment(agenda.id, itemId, c.id);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  return (
    <Card className="mb-4 p-4">
      <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
        <MessageCircle className="h-4 w-4" /> Commenti{list && list.length > 0 ? ` (${list.length})` : ''}
      </h2>
      {list && list.length === 0 && <p className="mb-3 text-sm text-slate-500 dark:text-slate-400">Nessun commento. Scrivi qualcosa per gli altri: riceveranno un avviso.</p>}
      {list && list.length > 0 && (
        <ul className="mb-3 space-y-3">
          {list.map((c) => (
            <li key={c.id} className="group flex gap-3">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand-light text-sm font-semibold text-brand dark:bg-blue-500/15 dark:text-blue-300">
                {(c.name || '?').charAt(0).toUpperCase()}
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm">
                  <span className="font-semibold text-ink dark:text-slate-100">{c.by === user.uid ? 'Tu' : c.name || 'Membro'}</span>
                  {c.createdAt && <span className="ml-2 text-xs text-slate-400">{formatInTz(c.createdAt, timezone, "d MMM 'alle' HH:mm")}</span>}
                </p>
                <p className="whitespace-pre-wrap break-words text-[15px] text-ink dark:text-slate-200">{c.text}</p>
              </div>
              {(c.by === user.uid || manager) && (
                <button onClick={() => remove(c)} aria-label="Elimina commento" className="self-start rounded-full p-1.5 text-slate-400 hover:bg-red-50 hover:text-urgent dark:hover:bg-red-500/10">
                  <Trash2 className="h-4 w-4" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={submit} className="flex items-end gap-2">
        <label className="sr-only" htmlFor="nuovo-commento">Scrivi un commento</label>
        <textarea
          id="nuovo-commento"
          rows={1}
          maxLength={COMMENT_MAX}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Scrivi un commento…"
          className="min-h-[44px] flex-1 resize-y rounded-2xl border border-slate-200 bg-white px-4 py-2.5 text-[15px] text-ink outline-none focus:border-brand focus:ring-2 focus:ring-brand/20 dark:border-night-border dark:bg-night dark:text-slate-100"
        />
        <button
          type="submit"
          disabled={!text.trim() || sending}
          aria-label="Invia commento"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-brand text-white shadow-fab transition disabled:opacity-40"
        >
          <Send className="h-5 w-5" />
        </button>
      </form>
    </Card>
  );
}
