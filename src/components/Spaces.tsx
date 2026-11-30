import { Briefcase, Home, Lock } from 'lucide-react';
import clsx from 'clsx';
import { Segmented } from './ui/Chips';
import { useData } from '../contexts/DataContext';
import { SCOPE_LABELS, SPACE_STYLES } from '../lib/spaces';
import type { Scope, SpaceKind } from '../lib/types';

/** Filtro Tutto / Casa / Lavoro dell'agenda unificata. Compare solo a chi fa parte di uno spazio Lavoro. */
export function ScopeSwitch({ className }: { className?: string }) {
  const { scope, setScope, hasWork } = useData();
  if (!hasWork) return null;
  return (
    <div className={className}>
      <Segmented<Scope>
        ariaLabel="Mostra impegni di"
        value={scope}
        onChange={setScope}
        options={(['tutto', 'casa', 'lavoro'] as Scope[]).map((s) => ({ value: s, label: SCOPE_LABELS[s] }))}
      />
    </div>
  );
}

export function SpaceIcon({ kind, className = 'h-4 w-4' }: { kind: SpaceKind | 'personale'; className?: string }) {
  if (kind === 'lavoro') return <Briefcase className={className} />;
  if (kind === 'casa') return <Home className={className} />;
  return <Lock className={className} />;
}

export function SpaceBadge({ kind, label, className }: { kind: SpaceKind; label: string; className?: string }) {
  return (
    <span className={clsx('inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-semibold', SPACE_STYLES[kind], className)}>
      <SpaceIcon kind={kind} className="h-3 w-3" />
      {label}
    </span>
  );
}
