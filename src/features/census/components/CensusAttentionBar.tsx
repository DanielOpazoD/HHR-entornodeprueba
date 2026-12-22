import type { PatientData } from '@/types/domain/patient';

/** Compact shortcut for the only actionable surveillance task: scales due for reapplication. */

import React, { useMemo } from 'react';
import { AlarmClock } from 'lucide-react';
import {
  buildCensusAttentionSummary,
  type CensusAttentionFilter,
  type CensusAttentionSummary,
} from '@/features/census/controllers/rowAcuityController';

interface CensusAttentionBarProps {
  compact?: boolean;
  beds: Record<string, PatientData>;
  censusIsoDay: string;
  activeFilter?: CensusAttentionFilter;
  onFilterChange?: (filter: CensusAttentionFilter) => void;
}

const scaleLabel = (count: number): string => `${count} ${count === 1 ? 'escala' : 'escalas'}`;

export const CensusAttentionBar: React.FC<CensusAttentionBarProps> = ({
  beds,
  compact = false,
  censusIsoDay,
  activeFilter = 'all',
  onFilterChange,
}) => {
  const summary: CensusAttentionSummary = useMemo(
    () => buildCensusAttentionSummary(beds, censusIsoDay),
    [beds, censusIsoDay]
  );

  if (!compact && summary.scale === 0 && activeFilter !== 'scale') return null;
  const active = activeFilter === 'scale';
  const hasDueScales = summary.scale > 0;

  return (
    <div
      role="group"
      aria-label="Vigilancia de escalas"
      data-testid="census-attention-bar"
      className="ml-0 inline-flex shrink-0 items-center"
    >
      <button
        type="button"
        aria-pressed={active}
        aria-label={`${scaleLabel(summary.scale)} por reaplicar. ${active ? 'Mostrar censo completo' : 'Mostrar solo pacientes con escalas por reaplicar'}`}
        data-testid="census-attention-filter-scale"
        title={
          hasDueScales ? `${scaleLabel(summary.scale)} por reaplicar` : 'Sin escalas por reaplicar'
        }
        onClick={() => onFilterChange?.(active ? 'all' : 'scale')}
        className={`inline-flex items-center gap-1 rounded-md border ${compact ? 'min-h-7 min-w-6 justify-center px-1.5 py-0.5 text-[10px] @max-[105px]:gap-px @max-[105px]:px-0.5' : 'min-h-8 px-2 py-1 text-[11px]'} font-semibold tabular-nums transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700 ${
          active
            ? 'border-amber-400 bg-amber-100 text-amber-800'
            : hasDueScales
              ? 'border-slate-200 bg-white text-slate-700 hover:border-amber-200 hover:bg-amber-50 hover:text-amber-700'
              : 'border-transparent bg-transparent text-slate-400 hover:border-slate-200 hover:bg-slate-50 hover:text-slate-600'
        }`}
      >
        <AlarmClock
          size={12}
          strokeWidth={hasDueScales || active ? 2.4 : 2}
          className={active ? 'text-amber-700' : hasDueScales ? 'text-amber-600' : 'text-slate-400'}
          aria-hidden="true"
        />
        {compact ? (hasDueScales ? summary.scale : null) : scaleLabel(summary.scale)}
        <span className="sr-only">por reaplicar</span>
      </button>
    </div>
  );
};
