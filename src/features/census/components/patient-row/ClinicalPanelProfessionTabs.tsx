import React from 'react';
import clsx from 'clsx';
import type { EvolutionProfession } from '@/features/rayen-import/clinical-panel';

export type EvolutionFilter = EvolutionProfession | 'handoffs';

const professionFilters = [
  { key: 'medical', label: 'Médico' },
  { key: 'nursing', label: 'Enfermería' },
  { key: 'other', label: 'Otros' },
] as const;

export const ClinicalPanelProfessionTabs: React.FC<{
  selected: EvolutionFilter;
  onSelect: (value: EvolutionFilter) => void;
  count: (value: EvolutionFilter) => number;
  children: React.ReactNode;
}> = ({ selected, onSelect, count, children }) => {
  const renderFilterButton = (key: EvolutionFilter, label: string): React.ReactElement => {
    const total = count(key);
    return (
      <button
        key={key}
        type="button"
        onClick={() => onSelect(key)}
        aria-label={`${label} (${total})`}
        aria-pressed={selected === key}
        className={clsx(
          'shrink-0 rounded-md px-1.5 py-1 text-xs font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700',
          selected === key
            ? 'bg-teal-100/70 font-semibold text-teal-800'
            : 'text-slate-600 hover:bg-slate-200/60'
        )}
      >
        {label}
        {total > 0 && (
          <span className="ml-1 hidden font-medium tabular-nums sm:inline">{total}</span>
        )}
      </button>
    );
  };

  return (
    <div
      className="flex shrink-0 flex-wrap items-center gap-0.5 border-b border-slate-200 bg-slate-50 px-1.5 py-1"
      role="group"
      aria-label="Filtrar evoluciones"
    >
      {professionFilters.map(({ key, label }) => renderFilterButton(key, label))}
      <div className="ml-0.5 flex shrink-0 items-center border-l border-slate-200 pl-1">
        {renderFilterButton('handoffs', 'Entregas')}
      </div>
      {children}
    </div>
  );
};
