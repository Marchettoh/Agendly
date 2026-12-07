import { useEffect, useState } from 'react';
import { Copy, MessageCircle, Share2 } from 'lucide-react';
import { Sheet } from './ui/Sheet';
import { Button } from './ui/Button';
import { useToast } from '../contexts/ToastContext';
import { whatsappUrl } from '../lib/invite';

export interface Invite {
  name: string;
  url: string;
  text: string;
  /** Per chi entra: "familiari" o "dipendenti" */
  who: string;
}

/** Invito a uno spazio: QR da inquadrare, WhatsApp, condividi, copia. */
export function InviteSheet({ invite, onClose }: { invite: Invite | null; onClose: () => void }) {
  const toast = useToast();
  const [qr, setQr] = useState<string | null>(null);

  useEffect(() => {
    setQr(null);
    if (!invite) return;
    let alive = true;
    // Libreria caricata solo quando serve
    import('qrcode')
      .then((m) => m.toDataURL(invite.url, { margin: 1, width: 480, errorCorrectionLevel: 'M', color: { dark: '#0f2a5f', light: '#ffffff' } }))
      .then((data) => alive && setQr(data))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [invite]);

  const copy = async () => {
    if (!invite) return;
    try {
      await navigator.clipboard.writeText(invite.url);
      toast.success('Link copiato');
    } catch {
      toast.error('Copia non riuscita');
    }
  };

  const share = async () => {
    if (!invite) return;
    try {
      await navigator.share({ title: 'Agendly', text: invite.text, url: invite.url });
    } catch {
      /* condivisione annullata */
    }
  };

  return (
    <Sheet open={!!invite} onClose={onClose} title={invite ? `Invita in “${invite.name}”` : ''}>
      {invite && (
        <div className="space-y-4">
          <p className="text-[15px] text-slate-600 dark:text-slate-300">
            I {invite.who} inquadrano il codice con la fotocamera, oppure mandagli il link. Chi entra deve creare un account Agendly.
          </p>
          <div className="flex justify-center">
            {qr ? (
              <img src={qr} alt={`Codice QR per entrare in ${invite.name}`} className="h-56 w-56 rounded-2xl border border-slate-100 bg-white p-2 dark:border-night-border" />
            ) : (
              <div className="h-56 w-56 animate-pulse rounded-2xl bg-slate-100 dark:bg-white/5" />
            )}
          </div>
          <a href={whatsappUrl(invite.text, invite.url)} target="_blank" rel="noreferrer" className="block">
            <Button block size="lg" className="bg-[#25D366] text-white hover:bg-[#1ebe5a]" icon={<MessageCircle className="h-5 w-5" />}>
              Invia su WhatsApp
            </Button>
          </a>
          <div className="grid grid-cols-2 gap-2">
            {typeof navigator !== 'undefined' && 'share' in navigator && (
              <Button variant="secondary" icon={<Share2 className="h-4 w-4" />} onClick={share}>
                Altre app
              </Button>
            )}
            <Button variant="outline" className={typeof navigator !== 'undefined' && 'share' in navigator ? '' : 'col-span-2'} icon={<Copy className="h-4 w-4" />} onClick={copy}>
              Copia link
            </Button>
          </div>
        </div>
      )}
    </Sheet>
  );
}
