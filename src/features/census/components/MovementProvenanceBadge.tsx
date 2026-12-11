import React from 'react';
import { CircleHelp, Download, Loader2, RefreshCw, ShieldCheck, UserRound } from 'lucide-react';
import type { MovementProvenance } from '@/types/domain/movements';
import { resolveMovementProvenancePresentation } from '@/features/census/controllers/movementProvenancePresentationController';

interface MovementProvenanceBadgeProps {
  provenance?: MovementProvenance;
  onClick?: () => void;
  isBusy?: boolean;
}

const TONE_CLASS = {
  teal: 'border-teal-200 bg-teal-50/70 text-teal-700',
  slate: 'border-slate-200 bg-slate-50 text-slate-500',
  amber: 'border-amber-200 bg-amber-50 text-amber-700',
} as const;

const ICONS = {
  verified: ShieldCheck,
  manual: UserRound,
  reclassified: RefreshCw,
  unknown: CircleHelp,
} as const;

export const MovementProvenanceBadge: React.FC<MovementProvenanceBadgeProps> = ({
  provenance,
  onClick,
  isBusy = false,
}) => {
  const presentation = resolveMovementProvenancePresentation(provenance);
  const Icon = ICONS[presentation.icon];
  const content = (
    <>
      <Icon size={10} aria-hidden="true" />
      {presentation.label ? <span className="truncate">{presentation.label}</span> : null}
    </>
  );
  const className = `inline-flex h-4 max-w-full items-center gap-1 rounded border px-1 text-[9px] font-medium leading-none print:hidden ${TONE_CLASS[presentation.tone]}`;
  if (onClick) {
    const title = isBusy
      ? 'Descargando informe de egreso…'
      : `${presentation.title}. Descargar PDF del egreso.`;
    return (
      <button
        type="button"
        className="inline-flex h-4 items-center gap-1 rounded px-1 text-[10px] font-medium text-slate-400 transition-colors hover:bg-slate-100 hover:text-teal-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700 disabled:cursor-progress disabled:opacity-70 print:hidden"
        title={isBusy ? 'Descargando informe de egreso…' : 'Descargar PDF del egreso'}
        aria-label={title}
        aria-busy={isBusy}
        data-testid="movement-provenance"
        disabled={isBusy}
        onClick={onClick}
      >
        {isBusy ? (
          <Loader2 size={10} className="motion-safe:animate-spin" aria-hidden="true" />
        ) : (
          <Download size={10} aria-hidden="true" />
        )}
        <span>Egreso</span>
      </button>
    );
  }
  return (
    <span
      className={className}
      title={provenance?.source === 'gestion_camas' ? undefined : presentation.title}
      aria-label={presentation.title}
      data-testid="movement-provenance"
    >
      {content}
    </span>
  );
};
