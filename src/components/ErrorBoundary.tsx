import { Component, type ErrorInfo, type ReactNode } from 'react';
import { reportError } from '../lib/monitoring';

/** Se una pagina si rompe, mostra un messaggio con "Ricarica" invece di una schermata bianca. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    if (info.componentStack) error.stack = `${error.stack ?? ''}\nComponenti:${info.componentStack}`.slice(0, 4000);
    reportError(error, 'react');
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div role="alert" className="mx-auto flex min-h-[60vh] max-w-sm flex-col items-center justify-center gap-4 px-6 text-center">
        <h1 className="text-xl font-bold text-brand-dark dark:text-white">Qualcosa è andato storto</h1>
        <p className="text-slate-600 dark:text-slate-300">Ci è arrivata una segnalazione automatica. I tuoi impegni sono al sicuro: ricarica la pagina per continuare.</p>
        <button onClick={() => window.location.reload()} className="h-11 rounded-xl bg-brand px-5 font-semibold text-white">
          Ricarica
        </button>
      </div>
    );
  }
}
